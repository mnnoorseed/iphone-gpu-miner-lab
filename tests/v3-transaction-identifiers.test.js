import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {getTransactionIdentifiers,stripWitnessTransaction} from "../v3/deep-core/transaction-identifiers.js";
const fromHex=s=>Uint8Array.from(s.match(/../g)||[],x=>parseInt(x,16));
const hash=b=>createHash("sha256").update(createHash("sha256").update(b).digest()).digest();
const reverseHex=b=>Buffer.from(b).reverse().toString("hex");
const witnessRaw="02000000"+"0001"+"01"+"00".repeat(32)+"00000000"+"00"+"ffffffff"+
"01"+"e803000000000000"+"01"+"51"+"01"+"02"+"aabb"+"00000000";
const strippedRaw="02000000"+"01"+"00".repeat(32)+"00000000"+"00"+"ffffffff"+
"01"+"e803000000000000"+"01"+"51"+"00000000";
test("SegWit txid hashes stripped serialization while wtxid hashes full serialization",async()=>{
 const raw=fromHex(witnessRaw),stripped=fromHex(strippedRaw);
 const parsed=stripWitnessTransaction(raw);
 assert.equal(parsed.hasWitness,true);
 assert.equal(Buffer.from(parsed.strippedBytes).toString("hex"),strippedRaw);
 const ids=await getTransactionIdentifiers(raw);
 assert.equal(ids.txid,reverseHex(hash(stripped)));
 assert.equal(ids.wtxid,reverseHex(hash(raw)));
 assert.notEqual(ids.txid,ids.wtxid);
});
test("Legacy transactions retain identical txid and wtxid",async()=>{
 const raw=fromHex(strippedRaw);
 const ids=await getTransactionIdentifiers(raw);
 assert.equal(ids.hasWitness,false);
 assert.equal(ids.txid,reverseHex(hash(raw)));
 assert.equal(ids.wtxid,ids.txid);
});
test("Transaction parser rejects non-canonical, unsupported and truncated witness encodings",()=>{
 const nonCanonical=fromHex("020000000000f d0100".replaceAll(" ",""));
 assert.throws(()=>stripWitnessTransaction(nonCanonical),/Non-canonical/);
 const unsupported=fromHex("020000000002");
 assert.throws(()=>stripWitnessTransaction(unsupported),/Unsupported transaction witness flag/);
 assert.throws(()=>stripWitnessTransaction(fromHex("02000000000101")),/Truncated/);
});
