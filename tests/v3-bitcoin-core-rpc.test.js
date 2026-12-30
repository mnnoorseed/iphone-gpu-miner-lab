import test from "node:test";
import assert from "node:assert/strict";
import {BitcoinCoreRpcClient,BitcoinCoreRpcError} from "../v3/deep-core/bitcoin-core-rpc.js";
const template=()=>({
 version:0x20000000,height:840000,curtime:1710000000,mintime:1709999900,
 previousblockhash:"11".repeat(32),bits:"17034219",
 target:"0000000000000000000342190000000000000000000000000000000000000000",
 transactions:[],rules:["segwit"],coinbasevalue:625000000,coinbaseaux:{flags:""}
});
function response(id,result,error=null){return {ok:true,status:200,json:async()=>({result,error,id})};}
test("Bitcoin Core RPC keeps Basic auth server-side and requests a SegWit block template",async()=>{
 const requests=[];
 const client=new BitcoinCoreRpcClient({url:"https://node.example.test:8332",username:"rpcuser",password:"rpcpass",fetchImpl:async(url,init)=>{
  requests.push({url,init});const body=JSON.parse(init.body);return response(body.id,template());
 }});
 const out=await client.getBlockTemplate();
 assert.equal(out.template.height,840000);
 assert.equal(requests.length,1);
 assert.equal(requests[0].url,"https://node.example.test:8332/");
 assert.equal(requests[0].init.headers.Authorization,"Basic "+btoa("rpcuser:rpcpass"));
 const body=JSON.parse(requests[0].init.body);
 assert.equal(body.jsonrpc,"1.0");assert.equal(body.method,"getblocktemplate");
 assert.deepEqual(body.params,[{rules:["segwit"]}]);
 assert.equal(requests[0].init.body.includes("rpcpass"),false);
});
test("Bitcoin Core RPC submits a serialized block and distinguishes acceptance from rejection",async()=>{
 const seen=[];
 const client=new BitcoinCoreRpcClient({url:"https://node.example.test/rpc",username:"u",password:"p",fetchImpl:async(_url,init)=>{
  const body=JSON.parse(init.body);seen.push(body);return response(body.id,seen.length===1?null:"duplicate");
 }});
 const accepted=await client.submitBlock("00ff","work-7");
 const rejected=await client.submitBlock("aabb");
 assert.deepEqual(accepted,{accepted:true,reason:null});
 assert.deepEqual(rejected,{accepted:false,reason:"duplicate"});
 assert.deepEqual(seen[0].params,["00ff",{workid:"work-7"}]);
 assert.deepEqual(seen[1].params,["aabb"]);
});
test("Bitcoin Core RPC surfaces node errors and rejects unsafe endpoints",async()=>{
 const client=new BitcoinCoreRpcClient({url:"https://node.example.test",username:"u",password:"p",fetchImpl:async(_url,init)=>{
  const body=JSON.parse(init.body);return response(body.id,null,{code:-10,message:"Node warming up"});
 }});
 await assert.rejects(()=>client.call("getblocktemplate",[]),e=>e instanceof BitcoinCoreRpcError&&e.code===-10&&/warming up/.test(e.message));
 assert.throws(()=>new BitcoinCoreRpcClient({url:"http://node.example.test",username:"u",password:"p"}),/HTTPS/);
 assert.throws(()=>new BitcoinCoreRpcClient({url:"https://u:p@node.example.test",username:"u",password:"p"}),/Do not embed/);
 assert.throws(()=>new BitcoinCoreRpcClient({url:"https://node.example.test",username:"u",password:""}),/required/);
});


test("HTTP RPC is accepted only for literal loopback addresses, not lookalike hostnames", async () => {
  for (const url of [
    "http://localhost:8332",
    "http://127.0.0.1:8332",
    "http://127.255.10.20:8332",
    "http://[::1]:8332"
  ]) {
    assert.doesNotThrow(() => new BitcoinCoreRpcClient({ url, username: "u", password: "p" }), url);
  }
  for (const url of [
    "http://127.evil.example:8332",
    "http://127.0.0.1.evil.example:8332",
    "http://127.999.0.1:8332",
    "http://[::2]:8332"
  ]) {
    assert.throws(() => new BitcoinCoreRpcClient({ url, username: "u", password: "p" }), /HTTPS|absolute URL/);
  }
});

test("uses a dedicated long timeout for Bitcoin Core long-poll template requests", async () => {
  const client = new BitcoinCoreRpcClient({
    url: "https://node.example.test",
    username: "u",
    password: "p",
    timeoutMs: 90000,
    longpollTimeoutMs: 610000,
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      return response(body.id, template());
    }
  });
  const calls = [];
  const originalCall = client.call.bind(client);
  client.call = async (method, params, options) => {
    calls.push({ method, params, options });
    return originalCall(method, params, options);
  };
  await client.getBlockTemplate();
  await client.getBlockTemplate({ longpollid: "longpoll-1" });
  assert.equal(calls[0].options.timeoutMs, 90000);
  assert.equal(calls[1].options.timeoutMs, 610000);
  assert.equal(calls[1].params[0].longpollid, "longpoll-1");
  assert.throws(() => new BitcoinCoreRpcClient({
    url: "https://node.example.test", username: "u", password: "p",
    longpollTimeoutMs: 660001
  }), /Long-poll timeout/);
});

test("caller aborts a pending Bitcoin Core long-poll request", async () => {
  const client = new BitcoinCoreRpcClient({
    url: "https://node.example.test", username: "u", password: "p",
    fetchImpl: async (_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener("abort", () => reject(new Error("fetch aborted")), { once: true });
    })
  });
  const controller = new AbortController();
  const pending = client.getBlockTemplate({ longpollid: "wait-for-update", signal: controller.signal });
  controller.abort(new Error("stop requested"));
  await assert.rejects(pending, /aborted by caller/);
});
