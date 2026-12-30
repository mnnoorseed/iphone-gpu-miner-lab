import test from "node:test";
import assert from "node:assert/strict";
import {decodeBitcoinAddress} from "../v3/deep-core/bitcoin-address.js";
import {buildCoinbaseTransaction} from "../v3/deep-core/coinbase-transaction.js";
const CHARSET="qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const GEN=[0x3b6a57b2,0x26508e6d,0x1ea119fa,0x3d4233dd,0x2a1462b3];
function polymod(values){let chk=1;for(const v of values){const top=chk>>>25;chk=((chk&0x1ffffff)<<5)^v;for(let i=0;i<5;i++)if((top>>>i)&1)chk^=GEN[i];}return chk>>>0;}
function expand(hrp){return [...hrp].map(c=>c.charCodeAt(0)>>>5).concat([0],[...hrp].map(c=>c.charCodeAt(0)&31));}
function convert(data,from,to){let acc=0,bits=0,out=[];for(const v of data){acc=((acc<<from)|v)&((1<<(from+to-1))-1);bits+=from;while(bits>=to){bits-=to;out.push((acc>>>bits)&((1<<to)-1));}}if(bits)out.push((acc<<(to-bits))&((1<<to)-1));return out;}
function witnessAddress(version,program,hrp="bc"){
 const data=[version,...convert(program,8,5)],constant=version===0?1:0x2bc830a3;
 const mod=polymod(expand(hrp).concat(data,[0,0,0,0,0,0]))^constant;
 const checksum=Array.from({length:6},(_,i)=>(mod>>>(5*(5-i)))&31);
 return hrp+"1"+data.concat(checksum).map(v=>CHARSET[v]).join("");
}
const template={height:840000,coinbasevalue:625000000,coinbaseFlags:"",defaultWitnessCommitment:null};
test("Mainnet Base58Check P2PKH and P2SH addresses decode to standard scripts",async()=>{
 const p2pkh=await decodeBitcoinAddress("1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa");
 assert.equal(p2pkh.type,"p2pkh");
 assert.equal(p2pkh.scriptPubKeyHex,"76a91462e907b15cbf27d5425399ebf6f0fb50ebb88f1888ac");
 const p2sh=await decodeBitcoinAddress("3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy");
 assert.equal(p2sh.type,"p2sh");
 assert.match(p2sh.scriptPubKeyHex,/^a914[0-9a-f]{40}87$/);
});
test("Mainnet Bech32 v0 and Bech32m Taproot addresses decode to witness scripts",async()=>{
 const pkh=Uint8Array.from({length:20},(_,i)=>i+1);
 const wsh=Uint8Array.from({length:32},(_,i)=>0x80+i);
 const tap=Uint8Array.from({length:32},(_,i)=>0x40+i);
 const a0=witnessAddress(0,pkh),a1=witnessAddress(0,wsh),aTap=witnessAddress(1,tap);
 assert.equal((await decodeBitcoinAddress(a0)).scriptPubKeyHex,"0014"+Buffer.from(pkh).toString("hex"));
 assert.equal((await decodeBitcoinAddress(a1)).scriptPubKeyHex,"0020"+Buffer.from(wsh).toString("hex"));
 assert.equal((await decodeBitcoinAddress(aTap)).scriptPubKeyHex,"5120"+Buffer.from(tap).toString("hex"));
 assert.equal((await decodeBitcoinAddress(aTap)).type,"p2tr");
});
test("Address decoder rejects wrong networks, mixed case and checksum corruption",async()=>{
 const valid=witnessAddress(0,new Uint8Array(20));
 await assert.rejects(()=>decodeBitcoinAddress(witnessAddress(0,new Uint8Array(20),"tb")),/mainnet/);
 await assert.rejects(()=>decodeBitcoinAddress(valid.slice(0,3).toUpperCase()+valid.slice(3)),/Mixed-case/);
 const corrupt=valid.slice(0,-1)+(valid.endsWith("q")?"p":"q");
 await assert.rejects(()=>decodeBitcoinAddress(corrupt),/checksum/);
 await assert.rejects(()=>decodeBitcoinAddress("1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfN1"),/checksum/);
});
test("Coinbase builder can use a validated central payout address",async()=>{
 const tx=await buildCoinbaseTransaction(template,{payoutAddress:"1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa"});
 assert.ok(tx.strippedHex.includes("76a91462e907b15cbf27d5425399ebf6f0fb50ebb88f1888ac"));
 await assert.rejects(()=>buildCoinbaseTransaction(template,{payoutAddress:"1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa",payoutScriptHex:"51"}),/exactly one/);
});
