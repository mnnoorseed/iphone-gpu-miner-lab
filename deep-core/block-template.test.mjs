import test from "node:test";
import assert from "node:assert/strict";
import { validateBlockTemplate } from "./block-template.mjs";

const sample={
  version:536870912,
  previousblockhash:"00".repeat(32),
  bits:"1d00ffff",
  height:1,
  curtime:1231006505,
  mintime:1231006505,
  coinbasevalue:5000000000,
  transactions:[],
  rules:["csv","segwit"],
  mutable:["time","transactions","prevblock"]
};

test("normalizes a valid Bitcoin Core-style block template",()=>{
  const t=validateBlockTemplate(sample);
  assert.equal(t.height,1);
  assert.equal(t.bits,0x1d00ffff);
  assert.equal(t.target,"00000000ffff0000000000000000000000000000000000000000000000000000");
  assert.deepEqual(t.rules,["csv","segwit"]);
  assert.equal(t.transactions.length,0);
});

test("validates transaction payloads and preserves dependencies",()=>{
  const t=validateBlockTemplate({...sample,transactions:[{
    data:"01020304",txid:"11".repeat(32),hash:"22".repeat(32),
    depends:[],fee:1200,sigops:2,weight:400
  }]});
  assert.equal(t.transactions[0].data,"01020304");
  assert.equal(t.transactions[0].fee,1200);
});

test("rejects malformed target, header ancestry, and transaction data",()=>{
  assert.throws(()=>validateBlockTemplate({...sample,bits:"1d80ffff"}),/negative/);
  assert.throws(()=>validateBlockTemplate({...sample,previousblockhash:"1234"}),/previousblockhash/);
  assert.throws(()=>validateBlockTemplate({...sample,transactions:[{data:"zz",txid:"11".repeat(32),hash:"22".repeat(32),depends:[],fee:0,sigops:0,weight:1}]}),/data/);
});

test("rejects invalid dependency indexes",()=>{
  assert.throws(()=>validateBlockTemplate({...sample,transactions:[{
    data:"00",txid:"11".repeat(32),hash:"22".repeat(32),
    depends:[2],fee:0,sigops:0,weight:1
  }]}),/dependencies/);
});
