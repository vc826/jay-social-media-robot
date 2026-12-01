const $=id=>document.getElementById(id);
let connected=false;
const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
async function api(url,opts={}){const r=await fetch(url,{...opts,headers:{"Content-Type":"application/json",...(opts.headers||{})}});const d=await r.json();if(!r.ok)throw new Error(d.error||"Request failed");return d}
function notice(msg){$("notice").textContent=msg}
function setConnected(data){connected=data.connected;$("connect").classList.toggle("hidden",connected);$("disconnect").classList.toggle("hidden",!connected);$("account").textContent=connected?`Connected: ${data.user?.name||"Facebook"}`:"Not connected";$("pageCount").textContent=data.pages.length;$("pageSelect").innerHTML=data.pages.length?data.pages.map(p=>`<option value="${esc(p.page_id)}">${esc(p.name)}</option>`).join(""):'<option value="">No Pages available</option>';$("pages").innerHTML=data.pages.length?data.pages.map(p=>`<span class="chip">${esc(p.name)}</span>`).join(""):"No Pages connected yet."}
async function load(){try{const d=await api("/api/status");setConnected(d);if(connected)await loadPosts()}catch(e){notice(e.message)}}
async function loadPosts(){try{const posts=await api("/api/posts");$("queuedCount").textContent=posts.filter(p=>p.status==="queued"||p.status==="publishing").length;$("publishedCount").textContent=posts.filter(p=>p.status==="published").length;$("failedCount").textContent=posts.filter(p=>p.status==="failed").length;$("posts").innerHTML=posts.length?posts.map(p=>`<article class="post"><div><small>${esc(p.page_name)} · ${new Date(p.scheduled_at).toLocaleString()}</small><p>${esc(p.message)}</p>${p.error?`<small>${esc(p.error)}</small>`:""}</div><div><span class="status ${esc(p.status)}">${esc(p.status)}</span>${p.status==="queued"?`<br><button class="outline cancel" data-id="${p.id}" style="margin-top:9px;padding:7px 10px">Cancel</button>`:""}</div></article>`).join(""):'<div class="empty">No posts in your queue yet.</div>';$("posts").querySelectorAll(".cancel").forEach(b=>b.onclick=async()=>{try{await api(`/api/posts/${b.dataset.id}`,{method:"DELETE"});await loadPosts()}catch(e){notice(e.message)}})}catch(e){notice(e.message)}}
$("connect").onclick=()=>location.href="/auth/facebook";
$("openFacebook").onclick=()=>{
  if(window.jayDesktop?.openFacebookWindow){
    window.jayDesktop.openFacebookWindow().catch(()=>window.open("https://www.facebook.com/","_blank","noopener,noreferrer"));
  }else{
    window.open("https://www.facebook.com/","_blank","noopener,noreferrer");
  }
};

$("disconnect").onclick=async()=>{if(!confirm("Disconnect Facebook from JAY?"))return;try{await api("/api/disconnect",{method:"POST"});await load()}catch(e){notice(e.message)}};
$("refresh").onclick=loadPosts;
$("scheduleBtn").onclick=async()=>{try{if(!connected)throw new Error("Connect Facebook first.");const date=new Date($("scheduleTime").value);if(!Number.isFinite(date.getTime()))throw new Error("Choose a date and time.");await api("/api/posts",{method:"POST",body:JSON.stringify({pageId:$("pageSelect").value,message:$("message").value,scheduledAt:date.getTime()})});$("message").value="";notice("Post added to the schedule.");await loadPosts()}catch(e){notice(e.message)}};
const defaultTime=new Date(Date.now()+3600000);defaultTime.setMinutes(defaultTime.getMinutes()-defaultTime.getTimezoneOffset());$("scheduleTime").value=defaultTime.toISOString().slice(0,16);
const params=new URLSearchParams(location.search);if(params.has("error"))notice(params.get("error"));if(params.has("connected"))notice("Facebook connected successfully.");
setInterval(()=>{if(connected)loadPosts()},30000);
function targetNotice(msg){$("targetNotice").textContent=msg}
let savedTargets=[];
const targetLabels={to_review:"To review",request_sent:"Friend request sent · manually confirmed",following:"Following · manually confirmed",friends:"Friends · manually confirmed",not_interested:"Not interested"};
function renderTargets(){
  const term=( $("targetFilter")?.value || "").trim().toLowerCase();
  const status=$("targetStatusFilter")?.value || "all";
  const rows=savedTargets.filter(t=>(status==="all"||t.status===status)&&[t.display_name,t.country,t.keyword,t.profile_url].join(" ").toLowerCase().includes(term));
  const counts=savedTargets.reduce((a,t)=>(a[t.status]=(a[t.status]||0)+1,a),{});
  $("targetSummary").textContent=`${savedTargets.length} saved · ${counts.to_review||0} to review · ${counts.request_sent||0} requests manually confirmed · ${counts.following||0} follows manually confirmed · ${counts.friends||0} friends confirmed`;
  $("targetList").innerHTML=rows.length?rows.map(t=>`<article class="post">
      <div><strong>${esc(t.display_name||"Facebook profile")}</strong><small style="display:block;margin-top:5px">${esc([t.country,t.keyword].filter(Boolean).join(" · "))}</small>
      <p><a href="${esc(t.profile_url)}" target="_blank" rel="noopener noreferrer" style="color:#79c9f1">${esc(t.profile_url)}</a></p>
      <small>Current status: ${esc(targetLabels[t.status]||t.status)} · Updated ${new Date(t.updated_at).toLocaleString()}</small>
      ${t.events?.length?`<details style="margin-top:8px"><summary class="muted">Status history (${t.events.length})</summary><div class="event-list">${t.events.map(e=>`<small>${new Date(e.created_at).toLocaleString()} · ${esc(targetLabels[e.to_status]||e.to_status)}</small>`).join("")}</div></details>`:""}</div>
      <div><select class="target-status" data-id="${t.id}" aria-label="Tracking status">${Object.entries(targetLabels).map(([v,l])=>`<option value="${v}" ${t.status===v?"selected":""}>${esc(l)}</option>`).join("")}</select><br><button class="outline open-target" data-url="${esc(t.profile_url)}" style="margin-top:8px">Open real profile ↗</button>
      <button class="outline delete-target" data-id="${t.id}" style="margin:8px 0 0 5px">Remove</button></div></article>`).join(""):'<div class="empty">No matching profiles. Add a profile URL or change your filters.</div>';
  $("targetList").querySelectorAll(".target-status").forEach(sel=>sel.onchange=async()=>{try{if(["request_sent","following","friends"].includes(sel.value)&&!confirm("Have you completed this action yourself on Facebook? JAY only records your confirmation.")){sel.value=savedTargets.find(t=>String(t.id)===sel.dataset.id)?.status||"to_review";return}await api(`/api/targets/${sel.dataset.id}`,{method:"PATCH",body:JSON.stringify({status:sel.value})});targetNotice("Manual tracker confirmation saved.");await loadTargets()}catch(e){targetNotice(e.message)}});
  $("targetList").querySelectorAll(".open-target").forEach(btn=>btn.onclick=()=>window.open(btn.dataset.url,"_blank","noopener,noreferrer"));
  $("targetList").querySelectorAll(".delete-target").forEach(btn=>btn.onclick=async()=>{if(!confirm("Remove this profile and its status history from JAY?"))return;try{await api(`/api/targets/${btn.dataset.id}`,{method:"DELETE"});await loadTargets()}catch(e){targetNotice(e.message)}});
}
async function loadTargets(){
  if(!connected)return;
  try{
    savedTargets=await api("/api/targets");
    renderTargets();
  }catch(e){targetNotice(e.message)}
}
$("targetFilter").oninput=renderTargets;$("targetStatusFilter").onchange=renderTargets;
$("searchTargets").onclick=()=>{
  const country=$("targetCountry").value.trim(), keyword=$("targetKeyword").value.trim();
  if(!country&&!keyword){targetNotice("Enter a country or keyword first.");return}
  const q=[keyword,country].filter(Boolean).join(" ");
  window.open("https://www.facebook.com/search/people/?q="+encodeURIComponent(q),"_blank","noopener,noreferrer");
  targetNotice("Facebook search opened. Search results are controlled by Facebook.");
};
$("addTarget").onclick=async()=>{
  try{
    if(!connected)throw new Error("Connect Facebook first.");
    await api("/api/targets",{method:"POST",body:JSON.stringify({country:$("targetCountry").value,keyword:$("targetKeyword").value,profileUrl:$("targetUrl").value,displayName:$("targetName").value})});
    $("targetUrl").value="";$("targetName").value="";targetNotice("Profile added to your review queue. No friend request or follow was sent.");await loadTargets();
  }catch(e){targetNotice(e.message)}
};
const originalLoad=load;
load=async()=>{await originalLoad();if(connected)await loadTargets()};
load();
