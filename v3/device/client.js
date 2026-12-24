import { GpuSha256dEngine } from "../../gpu-sha256d-midstate-engine-v3.js";

const $ = id => document.getElementById(id);
const MAX_NONCE_SPACE = 0x100000000;
const state = { connected:false, running:false, api:"", deviceId:"", credential:"", maxTexture:0, maxBatchSize:0, renderer:"", currentWork:null, benchmarkHps:null };
const memoryBudget = () => Number($("memory").value);
const hexToBytes = value => Uint8Array.from(value.match(/../g) || [], pair => Number.parseInt(pair,16));
const bytesToHex = value => Array.from(value,byte=>byte.toString(16).padStart(2,"0")).join("");
function meetsNetworkTarget(rawDigest,targetHex){
 const displayedHash=bytesToHex(Uint8Array.from(rawDigest).reverse());
 return BigInt("0x"+displayedHash)<=BigInt("0x"+targetHex);
}
function log(message){
 const lines=($("log").textContent+"\n"+new Date().toLocaleTimeString()+"  "+message).split("\n").slice(-70);
 $("log").textContent=lines.join("\n");
 $("log").scrollTop=$("log").scrollHeight;
}
function sleep(ms){return new Promise(resolve=>setTimeout(resolve,ms));}
function dimensionsForCount(count){
 const width=Math.min(state.maxTexture,Math.max(1,Math.floor(Math.sqrt(count))));
 const height=Math.max(1,Math.floor(count/width));
 if(height>state.maxTexture)throw new Error("Requested GPU batch exceeds this device's texture limits");
 return {width,height,count:width*height};
}
function credentials(){
 const api=$("api").value.trim().replace(/\/+$/,"");
 const deviceId=$("device").value.trim();
 const credential=$("credential").value.trim();
 if(!/^https:\/\//i.test(api))throw new Error("Worker API must use HTTPS");
 if(!deviceId||!credential)throw new Error("Device ID and credential are required");
 state.api=api;state.deviceId=deviceId;state.credential=credential;
}
async function api(path,{method="GET",body}={}){
 const headers={"authorization":"Bearer "+state.credential,"x-mini-miner-device":state.deviceId};
 if(body!==undefined)headers["content-type"]="application/json";
 const response=await fetch(state.api+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body),cache:"no-store"});
 let payload;
 try{payload=await response.json();}catch{throw new Error("Worker returned invalid JSON (HTTP "+response.status+")");}
 if(!response.ok){
  const error=new Error(payload.message||payload.error||"Worker request failed (HTTP "+response.status+")");
  error.status=response.status;error.payload=payload;throw error;
 }
 return payload;
}
function saveCredentials(){
 try{
  localStorage.setItem("mini-miner-v3-api",state.api);
  localStorage.setItem("mini-miner-v3-device",state.deviceId);
  if($("remember").checked)localStorage.setItem("mini-miner-v3-credential",state.credential);
  else localStorage.removeItem("mini-miner-v3-credential");
 }catch{
  log("Browser storage is unavailable; credentials will remain in memory for this page session.");
 }
}
async function probeGpu(){
 const canvas=document.createElement("canvas");
 const gl=canvas.getContext("webgl2",{antialias:false,alpha:false,depth:false,stencil:false});
 if(!gl)throw new Error("WebGL2 is unavailable in this browser");
 state.maxTexture=gl.getParameter(gl.MAX_TEXTURE_SIZE);
 const drawBuffers=gl.getParameter(gl.MAX_DRAW_BUFFERS),attachments=gl.getParameter(gl.MAX_COLOR_ATTACHMENTS);
 if(drawBuffers<3||attachments<3)throw new Error("This GPU does not expose the three integer attachments required by V3");
 state.renderer=gl.getParameter(gl.RENDERER);
 const budget=memoryBudget();
 state.maxBatchSize=Math.min(MAX_NONCE_SPACE,Math.floor(budget/96),state.maxTexture*state.maxTexture);
 gl.getExtension("WEBGL_lose_context")?.loseContext();
 if(state.maxBatchSize<256)throw new Error("GPU memory/texture limits are too small for a safe V3 batch");
 return {renderer:state.renderer,maxTexture:state.maxTexture,maxBatchSize:state.maxBatchSize,memoryBudgetBytes:budget};
}
async function benchmarkWork(work){
 const prefix=hexToBytes(work.headerPrefix);
 const target=work.target;
 const count=Math.min(16384,state.maxBatchSize);
 const dims=dimensionsForCount(count);
 const engine=new GpuSha256dEngine({width:dims.width,height:dims.height,memoryBudgetBytes:memoryBudget()});
 try{
  engine.setHeaderPrefix(prefix);
  // Benchmark only the compression path; target zero prevents a test hash being treated as block work.
  engine.setTarget("0".repeat(64));
  const result=await engine.benchmark(1500,8);
  state.benchmarkHps=result.hashesPerSecond;
  const profile={
   maxBatchSize:state.maxBatchSize,backend:"webgl2",
   hardwareConcurrency:navigator.hardwareConcurrency||1,
   thermalState:"unknown",
   benchmark:{hashes:result.hashes,elapsedMs:result.seconds*1000}
  };
  await api("/api/v3/device/profile",{method:"POST",body:profile});
  $("hashrate").textContent=(result.hashesPerSecond/1e6).toFixed(2)+" MH/s";
  log("GPU benchmark recorded: "+Math.round(result.hashesPerSecond).toLocaleString()+" H/s; batch ceiling "+state.maxBatchSize.toLocaleString()+".");
  return result;
 }finally{engine.dispose();}
}
async function connect(){
 $("connect").disabled=true;
 try{
  credentials();saveCredentials();
  const gpu=await probeGpu();
  $("engine").textContent="WebGL2 · "+gpu.renderer;
  const payload=await api("/api/v3/device/work");
  if(payload.work){
   state.currentWork=payload.work;
   $("height").textContent=String(payload.work.height);
   await benchmarkWork(payload.work);
  }else{
   await api("/api/v3/device/profile",{method:"POST",body:{
    maxBatchSize:state.maxBatchSize,backend:"webgl2",
    hardwareConcurrency:navigator.hardwareConcurrency||1,thermalState:"unknown"
   }});
   log("Device authenticated. No active Bitcoin Core work is published yet.");
  }
  state.connected=true;$("start").disabled=false;
  $("memory").disabled=true;
  log("Connected. GPU capability profile accepted by V3.");
 }catch(error){log("Connection failed: "+error.message);state.connected=false;$("start").disabled=true;}
 finally{$("connect").disabled=false;}
}
async function mine(){
 if(state.running)return;
 state.running=true;$("start").disabled=true;$("stop").disabled=false;
 let totalHashes=0,startedAt=performance.now(),lastReport=startedAt;
 try{
  while(state.running){
   let workPayload;
   try{workPayload=await api("/api/v3/device/work");}
   catch(error){if(error.status===401)throw error;log("Work query: "+error.message);await sleep(2500);continue;}
   const work=workPayload.work;
   if(!work||work.remainingNonces<1){$("height").textContent=work?String(work.height):"Waiting";await sleep(3000);continue;}
   state.currentWork=work;$("height").textContent=String(work.height);
   if(state.benchmarkHps===null){
    log("No throughput sample exists yet; benchmarking this GPU before requesting a lease.");
    await benchmarkWork(work);
   }
   let leasePayload;
   try{
    leasePayload=await api("/api/v3/device/lease",{method:"POST",body:{
     workId:work.workId,generation:work.generation,clientRequestId:crypto.randomUUID().replace(/-/g,"")
    }});
   }catch(error){
    if(error.status===401)throw error;
    if(error.status!==409)log("Lease request: "+error.message);
    await sleep(1500);continue;
   }
   const lease=leasePayload.lease,dispatchCount=Math.max(1,Math.min(lease.batchSize,leasePayload.plan.dispatchBatchSize,state.maxBatchSize));
   $("lease").textContent=lease.batchSize.toLocaleString()+" nonces";
   const prefix=hexToBytes(work.headerPrefix);
   let nonce=lease.startNonce;
   let engine=null,engineCount=0;
   const makeEngine=count=>{
    const dims=dimensionsForCount(count);
    return new GpuSha256dEngine({width:dims.width,height:dims.height,memoryBudgetBytes:memoryBudget()});
   };
   try{
    engine=makeEngine(dispatchCount);engineCount=engine.count;
    engine.setHeaderPrefix(prefix);engine.setTarget(work.target);
    while(state.running&&nonce<lease.endExclusive){
     let validCount=Math.min(engineCount,lease.endExclusive-nonce,MAX_NONCE_SPACE-nonce);
     if(validCount<1)break;
     if(validCount<engineCount){
      engine.dispose();engine=makeEngine(validCount);engineCount=engine.count;
      engine.setHeaderPrefix(prefix);engine.setTarget(work.target);
      validCount=engineCount;
     }
     engine.dispatch(nonce);engine.gl.finish();engine.readbackHits();
     totalHashes+=validCount;
     const hits=engine.getHits();
     let terminalCandidate=false;
     for(const hit of hits){
      if(hit.index>=validCount)continue;
      const foundNonce=hit.nonce;
      const gpuDigest=bytesToHex(hit.digest);
      const cpuDigest=await engine.verifyNonce(prefix,foundNonce);
      if(gpuDigest!==bytesToHex(cpuDigest))throw new Error("GPU candidate failed independent device-side SHA-256d verification");
      if(!meetsNetworkTarget(cpuDigest,work.target)){
       log("GPU comparator false positive at nonce "+foundNonce.toString(16)+"; CPU target check rejected it.");
       continue;
      }
      log("Network-target candidate found at nonce "+foundNonce.toString(16)+"; submitting to server for independent block verification.");
      try{
       const submitted=await api("/api/v3/device/candidate",{method:"POST",body:{
        workId:work.workId,generation:work.generation,leaseId:lease.leaseId,nonce:foundNonce
       }});
       log(submitted.accepted?"Bitcoin Core accepted the candidate block. Confirmation and payout are not yet established.":"Bitcoin Core returned a block rejection: "+(submitted.reason||"unspecified"));
       terminalCandidate=true;
      }catch(error){
       if(error.status===422){
        log("Server target verification disagreed at nonce "+foundNonce.toString(16)+"; continuing this lease.");
        continue;
       }
       if(error.status===504&&error.payload?.outcome==="unknown"){
        log("SUBMISSION OUTCOME UNKNOWN. Do not retry automatically. Check Bitcoin Core before any manual action.");
       }else log("Candidate submission failed: "+error.message);
       terminalCandidate=true;
      }
      if(terminalCandidate)break;
     }
     if(terminalCandidate){state.running=false;break;}
     nonce+=validCount;
     const now=performance.now();
     if(now-lastReport>=1000){
      const hps=totalHashes/((now-startedAt)/1000);
      $("hashrate").textContent=(hps/1e6).toFixed(2)+" MH/s";
      lastReport=now;
     }
     await sleep(0);
    }
    if(state.running&&nonce>=lease.endExclusive){
     try{
      const completed=await api("/api/v3/device/lease/complete",{method:"POST",body:{
       workId:work.workId,generation:work.generation,leaseId:lease.leaseId
      }});
      log("Nonce lease completed; "+completed.activeLeaseCount+" device lease(s) remain active.");
     }catch(error){
      if(error.status===409)log("Lease completion arrived after its work epoch changed; the stale lease was already fenced.");
      else log("Lease completion report failed: "+error.message);
     }
    }
   }finally{engine?.dispose();}
  }
 }catch(error){log("Mining stopped: "+error.message);state.running=false;}
 finally{
  state.running=false;$("start").disabled=!state.connected;$("stop").disabled=true;
  $("lease").textContent="—";
  log("Mining loop stopped.");
 }
}
function stop(){state.running=false;$("stop").disabled=true;log("Stop requested; current GPU dispatch will finish before exit.");}
$("connect").addEventListener("click",connect);
$("start").addEventListener("click",mine);
$("stop").addEventListener("click",stop);
try{
 $("api").value=localStorage.getItem("mini-miner-v3-api")||"";
 $("device").value=localStorage.getItem("mini-miner-v3-device")||"";
 const saved=localStorage.getItem("mini-miner-v3-credential");
 if(saved){$("credential").value=saved;$("remember").checked=true;}
}catch{}
