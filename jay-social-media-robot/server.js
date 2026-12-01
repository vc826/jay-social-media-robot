require("dotenv").config();
const express = require("express");
const session = require("express-session");
const SQLiteStore = require("connect-sqlite3")(session);
const Database = require("better-sqlite3");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const cron = require("node-cron");
const crypto = require("crypto");
const path = require("path");
const fs = require("fs");

const app = express();
const PORT = Number(process.env.PORT || 10000);
const BASE_URL = (process.env.BASE_URL || `http://localhost:${PORT}`).replace(/\/$/, "");
const VERSION = process.env.META_GRAPH_VERSION || "v27.0";
const GRAPH = `https://graph.facebook.com/${VERSION}`;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
fs.mkdirSync(DATA_DIR, { recursive: true });

if (!process.env.SESSION_SECRET || !process.env.TOKEN_ENCRYPTION_KEY) {
  console.warn("Set SESSION_SECRET and TOKEN_ENCRYPTION_KEY before production use.");
}
const keyHex = process.env.TOKEN_ENCRYPTION_KEY || "00".repeat(32);
if (!/^[0-9a-fA-F]{64}$/.test(keyHex)) throw new Error("TOKEN_ENCRYPTION_KEY must be exactly 64 hex characters.");
const ENC_KEY = Buffer.from(keyHex, "hex");
const db = new Database(path.join(DATA_DIR, "jay.sqlite"));
db.pragma("journal_mode = WAL");
db.exec(`
CREATE TABLE IF NOT EXISTS connections (
 id INTEGER PRIMARY KEY CHECK(id=1), fb_user_id TEXT NOT NULL, fb_name TEXT,
 user_token TEXT NOT NULL, token_expires_at INTEGER
);
CREATE TABLE IF NOT EXISTS pages (
 page_id TEXT PRIMARY KEY, name TEXT NOT NULL, page_token TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS posts (
 id INTEGER PRIMARY KEY AUTOINCREMENT, page_id TEXT NOT NULL, page_name TEXT NOT NULL,
 message TEXT NOT NULL, scheduled_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'queued',
 fb_post_id TEXT, error TEXT, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS targets (
 id INTEGER PRIMARY KEY AUTOINCREMENT, country TEXT DEFAULT '', keyword TEXT DEFAULT '',
 profile_url TEXT NOT NULL UNIQUE, display_name TEXT DEFAULT '',
 status TEXT NOT NULL DEFAULT 'to_review',
 notes TEXT DEFAULT '', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS target_events (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 target_id INTEGER NOT NULL REFERENCES targets(id) ON DELETE CASCADE,
 from_status TEXT, to_status TEXT NOT NULL, note TEXT DEFAULT '', created_at INTEGER NOT NULL
);
`);
const insertPost = db.prepare(`INSERT INTO posts(page_id,page_name,message,scheduled_at,status,created_at)
 VALUES(?,?,?,?, 'queued',?)`);

function encrypt(value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", ENC_KEY, iv);
  const data = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return [iv.toString("hex"), cipher.getAuthTag().toString("hex"), data.toString("hex")].join(":");
}
function decrypt(value) {
  const [iv, tag, data] = value.split(":");
  const decipher = crypto.createDecipheriv("aes-256-gcm", ENC_KEY, Buffer.from(iv, "hex"));
  decipher.setAuthTag(Buffer.from(tag, "hex"));
  return Buffer.concat([decipher.update(Buffer.from(data, "hex")), decipher.final()]).toString("utf8");
}
function requireAuth(req, res, next) {
  const saved = db.prepare("SELECT fb_user_id FROM connections WHERE id=1").get();
  if (!req.session.fbUser || !saved || saved.fb_user_id !== req.session.fbUser.id) {
    return res.status(401).json({ error: "Connect the Facebook account assigned to this private JAY instance." });
  }
  next();
}
function oauthConfig(res) {
  if (!process.env.META_APP_ID || !process.env.META_APP_SECRET) {
    res.status(503).json({ error: "Meta app credentials are not configured on the server." });
    return false;
  }
  return true;
}
async function graph(pathname, token, options={}) {
  const url = new URL(`${GRAPH}/${pathname.replace(/^\//, "")}`);
  const method = options.method || "GET";
  const params = options.params || {};
  const headers = {};
  let body;
  if (method === "GET") {
    Object.entries(params).forEach(([k,v]) => url.searchParams.set(k, String(v)));
    url.searchParams.set("access_token", token);
  } else {
    headers["Content-Type"] = "application/x-www-form-urlencoded";
    body = new URLSearchParams({ ...params, access_token: token }).toString();
  }
  const response = await fetch(url, { method, headers, body });
  const data = await response.json();
  if (!response.ok || data.error) throw new Error(data.error?.message || `Meta API error (${response.status})`);
  return data;
}
app.set("trust proxy", 1);
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: "1mb" }));
app.use(session({
  store: new SQLiteStore({ db: "sessions.sqlite", dir: DATA_DIR }),
  secret: process.env.SESSION_SECRET || "development-only-change-me",
  resave: false, saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", maxAge: 7*24*60*60*1000 }
}));
app.use("/api", rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: true, legacyHeaders: false }));
app.use(express.static(path.join(__dirname, "public")));

app.get("/api/status", (req,res) => {
  const conn = db.prepare("SELECT fb_user_id,fb_name,token_expires_at FROM connections WHERE id=1").get();
  res.json({ connected: !!conn && !!req.session.fbUser, user: conn ? {id:conn.fb_user_id,name:conn.fb_name} : null,
    pages: db.prepare("SELECT page_id,name FROM pages ORDER BY name").all() });
});
app.get("/auth/facebook", (req,res) => {
  if (!oauthConfig(res)) return;
  const state = crypto.randomBytes(24).toString("hex");
  req.session.oauthState = state;
  const redirect = `${BASE_URL}/auth/facebook/callback`;
  const params = new URLSearchParams({
    client_id: process.env.META_APP_ID, redirect_uri: redirect, state,
    response_type: "code",
    scope: "public_profile,pages_show_list,pages_manage_posts,pages_read_engagement"
  });
  res.redirect(`https://www.facebook.com/${VERSION}/dialog/oauth?${params}`);
});
app.get("/auth/facebook/callback", async (req,res) => {
  try {
    if (!req.query.code || !req.query.state || req.query.state !== req.session.oauthState) throw new Error("Invalid OAuth state. Please connect again.");
    delete req.session.oauthState;
    const redirect = `${BASE_URL}/auth/facebook/callback`;
    const tokenData = await graph("oauth/access_token", "", { method:"GET", params:{
      client_id:process.env.META_APP_ID, client_secret:process.env.META_APP_SECRET,
      redirect_uri:redirect, code:req.query.code
    }});
    // Exchange for a long-lived user token (typically around 60 days; Meta controls expiry).
    const longData = await graph("oauth/access_token", "", { method:"GET", params:{
      grant_type:"fb_exchange_token", client_id:process.env.META_APP_ID,
      client_secret:process.env.META_APP_SECRET, fb_exchange_token:tokenData.access_token
    }}).catch(() => tokenData);
    const token = longData.access_token || tokenData.access_token;
    const me = await graph("me", token, {params:{fields:"id,name"}});
    const existingOwner = db.prepare("SELECT fb_user_id FROM connections WHERE id=1").get();
    if (existingOwner && existingOwner.fb_user_id !== me.id) {
      throw new Error("This JAY instance is already assigned to a different Facebook account. Use a separate private deployment for another account.");
    }
    const accounts = await graph("me/accounts", token, {params:{fields:"id,name,access_token",limit:100}});
    const save = db.prepare(`INSERT INTO connections(id,fb_user_id,fb_name,user_token,token_expires_at)
      VALUES(1,?,?,?,?) ON CONFLICT(id) DO UPDATE SET fb_user_id=excluded.fb_user_id,fb_name=excluded.fb_name,user_token=excluded.user_token,token_expires_at=excluded.token_expires_at`);
    const expires = longData.expires_in ? Date.now()+longData.expires_in*1000 : null;
    save.run(me.id, me.name || "Facebook user", encrypt(token), expires);
    const replace = db.prepare(`INSERT INTO pages(page_id,name,page_token) VALUES(?,?,?)
      ON CONFLICT(page_id) DO UPDATE SET name=excluded.name,page_token=excluded.page_token`);
    const tx = db.transaction(items => { db.prepare("DELETE FROM pages").run(); for (const p of items) replace.run(p.id,p.name,encrypt(p.access_token)); });
    tx(accounts.data || []);
    req.session.fbUser = { id:me.id, name:me.name };
    res.redirect("/?connected=1");
  } catch (e) {
    console.error("OAuth callback:", e.message);
    res.redirect(`/?error=${encodeURIComponent(e.message)}`);
  }
});
app.post("/api/disconnect", requireAuth, (req,res) => {
  db.prepare("DELETE FROM connections").run();
  db.prepare("DELETE FROM pages").run();
  req.session.destroy(() => res.json({ok:true}));
});
app.get("/api/posts", requireAuth, (req,res) => {
  res.json(db.prepare("SELECT id,page_id,page_name,message,scheduled_at,status,fb_post_id,error FROM posts ORDER BY scheduled_at DESC LIMIT 200").all());
});
app.post("/api/posts", requireAuth, (req,res) => {
  const { pageId, message, scheduledAt } = req.body || {};
  const page = db.prepare("SELECT page_id,name FROM pages WHERE page_id=?").get(String(pageId || ""));
  const when = Number(scheduledAt);
  if (!page) return res.status(400).json({error:"Choose one of your connected Pages."});
  if (typeof message !== "string" || !message.trim() || message.length > 63206) return res.status(400).json({error:"Enter a post message (maximum 63,206 characters)."});
  if (!Number.isFinite(when) || when < Date.now()+60_000) return res.status(400).json({error:"Choose a schedule time at least one minute in the future."});
  const result = insertPost.run(page.page_id,page.name,message.trim(),when,Date.now());
  res.json({ok:true,id:result.lastInsertRowid});
});
app.delete("/api/posts/:id", requireAuth, (req,res) => {
  const result = db.prepare("DELETE FROM posts WHERE id=? AND status='queued'").run(Number(req.params.id));
  res.json({ok:result.changes===1});
});
app.get("/api/pages/:id/insights", requireAuth, async (req,res) => {
  try {
    const page = db.prepare("SELECT page_token FROM pages WHERE page_id=?").get(req.params.id);
    if (!page) return res.status(404).json({error:"Page not found."});
    const data = await graph(`${encodeURIComponent(req.params.id)}/insights`, decrypt(page.page_token), {
      params:{metric:"page_impressions,page_post_engagements",period:"day"}
    });
    res.json(data);
  } catch(e) { res.status(400).json({error:e.message}); }
});
// Target discovery is a saved review workflow. It never automates personal-profile actions.
function normalizeFacebookProfileUrl(value) {
  try {
    const u = new URL(value);
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    if (u.protocol !== "https:" || !["facebook.com", "m.facebook.com", "fb.com"].includes(host)) return null;
    if (u.pathname.startsWith("/search/") || u.pathname.startsWith("/groups/") || u.pathname.startsWith("/events/")) return null;
    // Keep only the profile identifier; remove tracking parameters and fragments.
    if (u.pathname === "/profile.php") {
      const id = u.searchParams.get("id");
      if (!id || !/^\d+$/.test(id)) return null;
      return `https://www.facebook.com/profile.php?id=${id}`;
    }
    const parts = u.pathname.split("/").filter(Boolean);
    if (!parts.length || ["watch", "reel", "marketplace", "pages", "login", "help"].includes(parts[0].toLowerCase())) return null;
    return `https://www.facebook.com/${parts.map(encodeURIComponent).join("/")}`;
  } catch { return null; }
}
app.get("/api/targets", requireAuth, (_req,res) => {
  const rows = db.prepare("SELECT id,country,keyword,profile_url,display_name,status,notes,created_at,updated_at FROM targets ORDER BY updated_at DESC").all();
  const events = db.prepare("SELECT target_id,from_status,to_status,note,created_at FROM target_events ORDER BY created_at DESC").all();
  const byTarget = new Map();
  for (const event of events) {
    if (!byTarget.has(event.target_id)) byTarget.set(event.target_id, []);
    if (byTarget.get(event.target_id).length < 8) byTarget.get(event.target_id).push(event);
  }
  res.json(rows.map(row => ({...row, events:byTarget.get(row.id)||[]})));
});
app.post("/api/targets", requireAuth, (req,res) => {
  const country = String(req.body?.country || "").trim().slice(0,100);
  const keyword = String(req.body?.keyword || "").trim().slice(0,160);
  const rawUrl = String(req.body?.profileUrl || "").trim();
  const profileUrl = normalizeFacebookProfileUrl(rawUrl);
  const displayName = String(req.body?.displayName || "").trim().slice(0,160);
  if (!profileUrl) return res.status(400).json({error:"Enter a valid HTTPS Facebook personal profile URL. Search, group, Page, and video links are not accepted."});
  try {
    const now = Date.now();
    const result = db.prepare(`INSERT INTO targets(country,keyword,profile_url,display_name,status,created_at,updated_at)
      VALUES(?,?,?,?, 'to_review',?,?)`).run(country,keyword,profileUrl,displayName,now,now);
    db.prepare("INSERT INTO target_events(target_id,from_status,to_status,note,created_at) VALUES(?,NULL,'to_review','Added to review queue',?)").run(result.lastInsertRowid,now);
    res.json({ok:true,id:result.lastInsertRowid,profileUrl});
  } catch(e) {
    if (String(e.code).includes("CONSTRAINT")) return res.status(409).json({error:"That Facebook profile is already in your review list."});
    res.status(500).json({error:"Could not save this profile."});
  }
});
app.patch("/api/targets/:id", requireAuth, (req,res) => {
  const allowed = ["to_review","request_sent","following","friends","not_interested"];
  const status = String(req.body?.status || "");
  const notes = String(req.body?.notes || "").trim().slice(0,1000);
  if (!allowed.includes(status)) return res.status(400).json({error:"Invalid tracking status."});
  const id = Number(req.params.id);
  const current = db.prepare("SELECT status FROM targets WHERE id=?").get(id);
  if (!current) return res.status(404).json({error:"Profile not found."});
  const now = Date.now();
  const tx = db.transaction(() => {
    db.prepare("UPDATE targets SET status=?,notes=?,updated_at=? WHERE id=?").run(status,notes,now,id);
    if (current.status !== status) db.prepare("INSERT INTO target_events(target_id,from_status,to_status,note,created_at) VALUES(?,?,?,?,?)").run(id,current.status,status,"Manually confirmed in JAY",now);
  });
  tx();
  res.json({ok:true,manualConfirmationRequired:true});
});
app.delete("/api/targets/:id", requireAuth, (req,res) => {
  const result = db.prepare("DELETE FROM targets WHERE id=?").run(Number(req.params.id));
  res.json({ok:result.changes===1});
});
app.get("/api/friend-tools", requireAuth, (_req,res) => res.json({
  message:"Search Facebook using its own search page, save profile URLs, and track actions only after you complete them yourself on Facebook. JAY does not send requests, follow profiles, or scrape people.",
  tools:["Country and keyword search links","Normalized profile URL validation and duplicate detection","Manual status tracker with timestamped change history"]
}));

// Publish queued posts. For reliable scheduling on Render, use an always-on instance/worker.
async function publishDue() {
  const due = db.prepare("SELECT * FROM posts WHERE status='queued' AND scheduled_at<=? ORDER BY scheduled_at LIMIT 10").all(Date.now());
  for (const post of due) {
    const page = db.prepare("SELECT page_token FROM pages WHERE page_id=?").get(post.page_id);
    if (!page) {
      db.prepare("UPDATE posts SET status='failed',error=? WHERE id=?").run("Page connection missing. Reconnect Facebook.",post.id);
      continue;
    }
    try {
      db.prepare("UPDATE posts SET status='publishing' WHERE id=?").run(post.id);
      const result = await graph(`${encodeURIComponent(post.page_id)}/feed`, decrypt(page.page_token), {
        method:"POST", params:{message:post.message}
      });
      db.prepare("UPDATE posts SET status='published',fb_post_id=?,error=NULL WHERE id=?").run(result.id,post.id);
    } catch(e) {
      db.prepare("UPDATE posts SET status='failed',error=? WHERE id=?").run(e.message.slice(0,500),post.id);
    }
  }
}
cron.schedule("* * * * *", () => publishDue().catch(e => console.error("Scheduler:",e.message)));
app.get("/health", (_req,res)=>res.json({ok:true,service:"JAY Social Media Robot"}));
app.get("*", (_req,res)=>res.sendFile(path.join(__dirname,"public","index.html")));
app.listen(PORT,"0.0.0.0",()=>console.log(`JAY Social Media Robot listening on ${PORT}`));
