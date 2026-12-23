import { compactBitsToTarget } from "./bitcoin-work.mjs";

const HEX=/^(?:[0-9a-f]{2})+$/i;
const HASH=/^[0-9a-f]{64}$/i;
const isUint=(v)=>Number.isSafeInteger(v)&&v>=0;

export function validateBlockTemplate(template){
  if(!template||typeof template!=="object"||Array.isArray(template))throw new TypeError("Block template must be an object");
  if(!Number.isInteger(template.version)||template.version< -0x80000000||template.version>0x7fffffff)throw new TypeError("Template version must be int32");
  if(typeof template.previousblockhash!=="string"||!HASH.test(template.previousblockhash))throw new TypeError("Template previousblockhash must be 32-byte hex");
  if(typeof template.bits!=="string"||!/^[0-9a-f]{8}$/i.test(template.bits))throw new TypeError("Template bits must be 4-byte hex");
  const bits=parseInt(template.bits,16);
  const target=compactBitsToTarget(bits);
  if(!isUint(template.height)||template.height<1)throw new TypeError("Template height must be a positive safe integer");
  if(!isUint(template.curtime)||!isUint(template.mintime)||template.curtime<template.mintime)throw new TypeError("Template time fields are invalid");
  if(!isUint(template.coinbasevalue)||template.coinbasevalue===0)throw new TypeError("Template coinbasevalue must be a positive safe integer");
  if(!Array.isArray(template.transactions))throw new TypeError("Template transactions must be an array");
  const transactions=template.transactions.map((tx,index)=>{
    if(!tx||typeof tx!=="object"||Array.isArray(tx))throw new TypeError("Template transaction "+index+" is invalid");
    if(typeof tx.data!=="string"||!HEX.test(tx.data))throw new TypeError("Template transaction "+index+" data must be non-empty hex");
    if(typeof tx.txid!=="string"||!HASH.test(tx.txid))throw new TypeError("Template transaction "+index+" txid must be 32-byte hex");
    if(typeof tx.hash!=="string"||!HASH.test(tx.hash))throw new TypeError("Template transaction "+index+" hash must be 32-byte hex");
    if(!Array.isArray(tx.depends)||!tx.depends.every(n=>Number.isInteger(n)&&n>=1&&n<=template.transactions.length))throw new TypeError("Template transaction "+index+" dependencies are invalid");
    if(!isUint(tx.fee)||!isUint(tx.sigops)||!isUint(tx.weight))throw new TypeError("Template transaction "+index+" fee/sigops/weight are invalid");
    return {data:tx.data.toLowerCase(),txid:tx.txid.toLowerCase(),hash:tx.hash.toLowerCase(),depends:[...tx.depends],fee:tx.fee,sigops:tx.sigops,weight:tx.weight};
  });
  if(template.default_witness_commitment!==undefined&&
     (typeof template.default_witness_commitment!=="string"||!HEX.test(template.default_witness_commitment))) {
    throw new TypeError("Template default_witness_commitment must be hex");
  }
  if(template.rules!==undefined&&(!Array.isArray(template.rules)||!template.rules.every(v=>typeof v==="string")))throw new TypeError("Template rules must be strings");
  if(template.mutable!==undefined&&(!Array.isArray(template.mutable)||!template.mutable.every(v=>typeof v==="string")))throw new TypeError("Template mutable must be strings");
  return Object.freeze({
    version:template.version,
    previousBlockHash:template.previousblockhash.toLowerCase(),
    bits,
    target:target.toString(16).padStart(64,"0"),
    height:template.height,
    currentTime:template.curtime,
    minimumTime:template.mintime,
    coinbaseValue:template.coinbasevalue,
    transactions,
    defaultWitnessCommitment:template.default_witness_commitment?.toLowerCase()??null,
    rules:[...(template.rules??[])],
    mutable:[...(template.mutable??[])],
    longpollId:typeof template.longpollid==="string"?template.longpollid:null,
    workId:typeof template.workid==="string"?template.workid:null
  });
}
