const GH = "https://api.github.com";
const json = (data, status=200) => new Response(JSON.stringify(data), {
  status, headers: {"content-type":"application/json; charset=utf-8",
  "access-control-allow-origin":"*", "access-control-allow-methods":"POST,OPTIONS",
  "access-control-allow-headers":"Content-Type, X-EROS-KEY"}
});
async function gh(env, path, options={}) {
  const res = await fetch(GH + path, {
    ...options,
    headers: {
      "Authorization": `Bearer ${env.GITHUB_TOKEN}`,
      "Accept":"application/vnd.github+json",
      "X-GitHub-Api-Version":"2022-11-28",
      "User-Agent":"Eros-APK-Cloud",
      ...(options.headers||{})
    }
  });
  const data = await res.json().catch(()=>({}));
  if (!res.ok) throw new Error(data.message || `GitHub API ${res.status}`);
  return data;
}
function safePath(p) {
  if (typeof p !== "string" || !p || p.startsWith("/") || p.includes("\\") ||
      p.split("/").some(x => !x || x === "." || x === "..") ||
      !/^[a-zA-Z0-9._/@()+ -]+$/.test(p)) throw new Error("Caminho de arquivo inválido: " + p);
  return p;
}
export default {
 async fetch(request, env) {
  if (request.method === "OPTIONS") return new Response(null,{headers:{
    "access-control-allow-origin":"*","access-control-allow-methods":"POST,OPTIONS",
    "access-control-allow-headers":"Content-Type","access-control-max-age":"86400"}});
  const url = new URL(request.url);
  if (url.pathname !== "/build" || request.method !== "POST") return json({error:"Rota não encontrada."},404);
  try {
   if (!env.GITHUB_TOKEN || !env.GITHUB_OWNER || !env.GITHUB_REPO || !env.EROS_ACCESS_KEY) throw new Error("Worker sem secrets GITHUB_TOKEN, GITHUB_OWNER, GITHUB_REPO ou EROS_ACCESS_KEY.");
   if (request.headers.get("X-EROS-KEY") !== env.EROS_ACCESS_KEY) return json({error:"Chave de acesso inválida."},401);
   const raw = await request.text();
   if (raw.length > 18 * 1024 * 1024) return json({error:"Projeto muito grande. Limite de envio: 18 MB em JSON/base64."},413);
   const body = JSON.parse(raw);
   const appName = String(body.appName || "Meu Aplicativo").trim().slice(0,40);
   const appId = String(body.appId || "com.erosapk.meuapp").toLowerCase();
   if (!/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(appId)) throw new Error("Identificador Android inválido.");
   if (!Array.isArray(body.files) || !body.files.length || body.files.length > 250) throw new Error("Projeto vazio ou com mais de 250 arquivos.");
   const jobId = crypto.randomUUID().replaceAll("-","").slice(0,20);
   const branch = env.GITHUB_BRANCH || "main";
   const repo = `/${env.GITHUB_OWNER}/${env.GITHUB_REPO}`;
   const ref = await gh(env,`${repo}/git/ref/heads/${branch}`);
   const parent = ref.object.sha;
   const treeItems = [];
   let total = 0, hasEntry = false;
   for (const f of body.files) {
    const p = safePath(f.path);
    if (p === "__eros_icon.png") continue;
    if (p.toLowerCase() === String(body.entryFile||"").toLowerCase()) hasEntry = true;
    const b64 = String(f.data||"");
    total += b64.length;
    if (total > 12*1024*1024) throw new Error("Arquivos excedem o limite de 12 MB.");
    const blob = await gh(env,`${repo}/git/blobs`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({content:b64,encoding:"base64"})});
    treeItems.push({path:`projects/${jobId}/web/${p}`,mode:"100644",type:"blob",sha:blob.sha});
   }
   if (!hasEntry) throw new Error("O arquivo HTML principal não foi encontrado no envio.");
   const config = {appName,appId,entryFile:body.entryFile,jobId};
   const configBlob = await gh(env,`${repo}/git/blobs`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({content:JSON.stringify(config,null,2),encoding:"utf-8"})});
   treeItems.push({path:`projects/${jobId}/eros-config.json`,mode:"100644",type:"blob",sha:configBlob.sha});
   const icon = body.files.find(f=>f.path==="__eros_icon.png");
   if (icon) {
    const ib = await gh(env,`${repo}/git/blobs`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({content:icon.data,encoding:"base64"})});
    treeItems.push({path:`projects/${jobId}/icon.png`,mode:"100644",type:"blob",sha:ib.sha});
   }
   const tree = await gh(env,`${repo}/git/trees`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({base_tree:parent,tree:treeItems})});
   const commit = await gh(env,`${repo}/git/commits`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({message:`Eros APK build ${jobId}`,tree:tree.sha,parents:[parent]})});
   await gh(env,`${repo}/git/refs/heads/${branch}`,{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({sha:commit.sha})});
   await gh(env,`${repo}/actions/workflows/android-build.yml/dispatches`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({ref:branch,inputs:{job_id:jobId}})});
   return json({ok:true,jobId,actionsUrl:`https://github.com/${env.GITHUB_OWNER}/${env.GITHUB_REPO}/actions`});
  } catch(e) { return json({error:e.message || "Erro interno."},400); }
 }
};
