const $=id=>document.getElementById(id);
function connection(){
 const api=$("api").value.trim().replace(/\/+$/,"");
 const token=$("token").value.trim();
 if(!/^https:\/\//i.test(api))throw new Error("Worker API must use HTTPS");
 if(token.length<32)throw new Error("Admin token must contain at least 32 characters");
 return {api,token};
}
async function request(path,{method="POST",body}={}){
 const {api,token}=connection();
 const headers={authorization:"Bearer "+token};
 if(body!==undefined)headers["content-type"]="application/json";
 const response=await fetch(api+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body),cache:"no-store"});
 let payload;
 try{payload=await response.json();}catch{throw new Error("Worker returned invalid JSON (HTTP "+response.status+")");}
 if(!response.ok)throw new Error(payload.error||payload.message||"Request failed (HTTP "+response.status+")");
 return payload;
}
function show(id,value){$(id).textContent=JSON.stringify(value,null,2);}
$("create").addEventListener("click",async()=>{
 const button=$("create");button.disabled=true;
 try{
  const ownerId=$("owner").value.trim();
  if(!ownerId)throw new Error("Owner ID is required");
  const result=await request("/api/v3/admin/devices",{body:{ownerId}});
  show("deviceResult",result);
  $("revokeId").value=result.device.deviceId;
 }catch(error){show("deviceResult",{ok:false,error:error.message});}
 finally{button.disabled=false;}
});
$("start").addEventListener("click",async()=>{
 const button=$("start");button.disabled=true;
 try{
  const result=await request("/api/v3/admin/work/start");
  show("workResult",result);
 }catch(error){show("workResult",{ok:false,error:error.message});}
 finally{button.disabled=false;}
});
$("revoke").addEventListener("click",async()=>{
 const button=$("revoke");button.disabled=true;
 try{
  const deviceId=$("revokeId").value.trim();
  if(!deviceId)throw new Error("Device ID is required");
  const result=await request("/api/v3/admin/devices/revoke",{body:{deviceId}});
  show("revokeResult",result);
 }catch(error){show("revokeResult",{ok:false,error:error.message});}
 finally{button.disabled=false;}
});
$("status").addEventListener("click",async()=>{
 const button=$("status");button.disabled=true;
 try{show("workResult",await request("/api/v3/admin/work/status",{method:"GET"}));}
 catch(error){show("workResult",{ok:false,error:error.message});}
 finally{button.disabled=false;}
});
$("stop").addEventListener("click",async()=>{
 const button=$("stop");button.disabled=true;
 try{show("workResult",await request("/api/v3/admin/work/stop"));}
 catch(error){show("workResult",{ok:false,error:error.message});}
 finally{button.disabled=false;}
});

$("poolStatus").addEventListener("click",async()=>{
 const button=$("poolStatus");button.disabled=true;
 try{show("poolResult",await request("/api/v3/admin/pool/status",{method:"GET"}));}
 catch(error){show("poolResult",{ok:false,error:error.message});}
 finally{button.disabled=false;}
});

$("poolDiagnostic").addEventListener("click",async()=>{
 const button=$("poolDiagnostic");button.disabled=true;
 try{show("diagnosticResult",await request("/api/v3/admin/pool/diagnostic",{method:"GET"}));}
 catch(error){show("diagnosticResult",{ok:false,error:error.message});}
 finally{button.disabled=false;}
});
