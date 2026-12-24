// Server-only Bitcoin Core JSON-RPC adapter for Mini Miner V3.
// Never import this module into browser/device code: RPC credentials must remain server-side.
import {parseBitcoinCoreTemplate} from "./bitcoin-core-template.js";

function basicAuth(username,password){
 if(typeof username!=="string"||!username||typeof password!=="string"||!password)throw new TypeError("Bitcoin Core RPC username and password are required");
 if(/[\r\n]/.test(username+password))throw new TypeError("RPC credentials cannot contain line breaks");
 const raw=username+":"+password;
 if(!/^[\x20-\x7e]+$/.test(raw))throw new TypeError("RPC credentials must use printable ASCII");
 return "Basic "+btoa(raw);
}
function validateEndpoint(value){
 let url;
 try{url=new URL(value);}catch{throw new TypeError("Bitcoin Core RPC endpoint must be an absolute URL");}
 if(url.username||url.password)throw new TypeError("Do not embed RPC credentials in the endpoint URL");
 const host=url.hostname.toLowerCase();
 const ipv4=host.split(".");
 const isLoopbackV4=ipv4.length===4&&ipv4.every(part=>/^\\d{1,3}$/.test(part)&&Number(part)>=0&&Number(part)<=255)&&Number(ipv4[0])===127;
 const local=host==="localhost"||host==="::1"||host==="[::1]"||isLoopbackV4;
 if(url.protocol!=="https:"&&!(url.protocol==="http:"&&local))throw new TypeError("Bitcoin Core RPC must use HTTPS; HTTP is allowed only for loopback tests");
 if(url.hash)throw new TypeError("Bitcoin Core RPC endpoint must not contain a URL fragment");
 return url.toString();
}
export class BitcoinCoreRpcError extends Error{
 constructor(message,{code=null,data=null}={}){super(message);this.name="BitcoinCoreRpcError";this.code=code;this.data=data;}
}
export class BitcoinCoreRpcClient{
 constructor({url,username,password,fetchImpl=globalThis.fetch,timeoutMs=90000,longpollTimeoutMs=610000}={}){
  this.url=validateEndpoint(url);
  this.authorization=basicAuth(username,password);
  if(typeof fetchImpl!=="function")throw new TypeError("A Fetch-compatible implementation is required");
  if(!Number.isInteger(timeoutMs)||timeoutMs<1000||timeoutMs>120000)throw new RangeError("RPC timeout must be between 1 and 120 seconds");
  if(!Number.isInteger(longpollTimeoutMs)||longpollTimeoutMs<1000||longpollTimeoutMs>660000)throw new RangeError("Long-poll timeout must be between 1 and 660 seconds");
  this.fetchImpl=fetchImpl;this.timeoutMs=timeoutMs;this.longpollTimeoutMs=longpollTimeoutMs;this.nextId=1;
 }
 async call(method,params=[],{timeoutMs=this.timeoutMs,signal:externalSignal=null}={}){
  if(typeof method!=="string"||!method||!Array.isArray(params))throw new TypeError("RPC method and params are invalid");
  if(!Number.isInteger(timeoutMs)||timeoutMs<1000||timeoutMs>660000)throw new RangeError("RPC call timeout must be between 1 and 660 seconds");
  const id=this.nextId++;
  const controller=new AbortController();
  const abortFromCaller=()=>controller.abort(externalSignal?.reason||new Error("Bitcoin Core RPC aborted by caller"));
  if(externalSignal?.aborted)abortFromCaller();
  else externalSignal?.addEventListener("abort",abortFromCaller,{once:true});
  const timer=setTimeout(()=>controller.abort(new Error("Bitcoin Core RPC timed out")),timeoutMs);
  try{
   const response=await this.fetchImpl(this.url,{
    method:"POST",signal:controller.signal,
    headers:{"Authorization":this.authorization,"Content-Type":"application/json","Accept":"application/json"},
    body:JSON.stringify({jsonrpc:"1.0",id,method,params})
   });
   if(!response||!response.ok)throw new BitcoinCoreRpcError("Bitcoin Core RPC HTTP request failed"+(response?" (status "+response.status+")":""));
   let payload;
   try{payload=await response.json();}catch{throw new BitcoinCoreRpcError("Bitcoin Core RPC returned invalid JSON");}
   if(!payload||payload.id!==id)throw new BitcoinCoreRpcError("Bitcoin Core RPC response ID mismatch");
   if(payload.error)throw new BitcoinCoreRpcError("Bitcoin Core RPC "+method+" failed: "+String(payload.error.message||"unknown error"),{code:payload.error.code??null,data:payload.error.data??null});
   if(!Object.hasOwn(payload,"result"))throw new BitcoinCoreRpcError("Bitcoin Core RPC response omitted result");
   return payload.result;
  }catch(error){
   if(error instanceof BitcoinCoreRpcError)throw error;
   if(externalSignal?.aborted)throw new BitcoinCoreRpcError("Bitcoin Core RPC "+method+" aborted by caller");
   if(controller.signal.aborted)throw new BitcoinCoreRpcError("Bitcoin Core RPC "+method+" timed out");
   throw new BitcoinCoreRpcError("Bitcoin Core RPC "+method+" transport failed: "+String(error?.message||error));
  }finally{clearTimeout(timer);externalSignal?.removeEventListener("abort",abortFromCaller);}
 }
 async getBlockTemplate({rules=["segwit"],longpollid=null,signal=null}={}){
  if(!Array.isArray(rules)||rules.length<1||rules.some(r=>typeof r!=="string"||!r))throw new TypeError("At least one Bitcoin Core template rule is required");
  const request={rules:[...new Set(rules)]};
  if(longpollid!==null){if(typeof longpollid!=="string"||!longpollid)throw new TypeError("longpollid must be a non-empty string");request.longpollid=longpollid;}
  // Bitcoin Core long-poll requests can intentionally wait for a template update;
  // give them a separate timeout instead of aborting them at the ordinary RPC limit.
  const raw=await this.call("getblocktemplate",[request],{timeoutMs:longpollid===null?this.timeoutMs:this.longpollTimeoutMs,signal});
  return Object.freeze({raw,template:parseBitcoinCoreTemplate(raw)});
 }
 async submitBlock(blockHex,workid=null){
  if(typeof blockHex!=="string"||blockHex.length===0||blockHex.length%2||!/^[0-9a-f]+$/i.test(blockHex))throw new TypeError("Serialized block must be non-empty even-length hex");
  const params=[blockHex.toLowerCase()];
  if(workid!==null){if(typeof workid!=="string"||!workid)throw new TypeError("workid must be a non-empty string");params.push({workid});}
  const result=await this.call("submitblock",params);
  return Object.freeze({accepted:result===null,reason:result===null?null:String(result)});
 }
}
