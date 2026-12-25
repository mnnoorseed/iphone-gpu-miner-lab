// Mainnet Bitcoin address decoder for coinbase scriptPubKey construction.
import {sha256dBytes,concatBytes} from "../../stratum-core.js";
const BASE58="123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const BECH32="qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const GENERATORS=[0x3b6a57b2,0x26508e6d,0x1ea119fa,0x3d4233dd,0x2a1462b3];
const BECH32_CONST=1,BECH32M_CONST=0x2bc830a3;
function hex(bytes){return Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");}
function polymod(values){
 let chk=1;
 for(const value of values){
  const top=chk>>>25;chk=((chk&0x1ffffff)<<5)^value;
  for(let i=0;i<5;i++)if((top>>>i)&1)chk^=GENERATORS[i];
 }
 return chk>>>0;
}
function expandHrp(hrp){return [...hrp].map(c=>c.charCodeAt(0)>>>5).concat([0],[...hrp].map(c=>c.charCodeAt(0)&31));}
function convertBits(data,from,to,pad){
 let acc=0,bits=0;const out=[],maxv=(1<<to)-1,maxAcc=(1<<(from+to-1))-1;
 for(const value of data){
  if(value<0||(value>>>from)!==0)throw new TypeError("Invalid witness address data value");
  acc=((acc<<from)|value)&maxAcc;bits+=from;
  while(bits>=to){bits-=to;out.push((acc>>>bits)&maxv);}
 }
 if(pad){if(bits)out.push((acc<<(to-bits))&maxv);}
 else if(bits>=from||((acc<<(to-bits))&maxv)!==0)throw new TypeError("Invalid witness address padding");
 return Uint8Array.from(out);
}
async function decodeBase58Check(address){
 let value=0n;
 for(const c of address){const digit=BASE58.indexOf(c);if(digit<0)throw new TypeError("Invalid Base58 character");value=value*58n+BigInt(digit);}
 let body=[];
 while(value>0n){body.push(Number(value&255n));value>>=8n;}
 body.reverse();
 let zeros=0;while(zeros<address.length&&address[zeros]==="1")zeros++;
 const decoded=new Uint8Array(zeros+body.length);decoded.set(body,zeros);
 if(decoded.length!==25)throw new TypeError("Mainnet Base58Check address must decode to 25 bytes");
 const payload=decoded.subarray(0,21),checksum=decoded.subarray(21);
 const expected=(await sha256dBytes(payload)).subarray(0,4);
 if(expected.some((v,i)=>v!==checksum[i]))throw new TypeError("Base58Check checksum mismatch");
 const version=payload[0],hash160=payload.subarray(1);
 if(version===0)return {type:"p2pkh",scriptPubKeyHex:"76a914"+hex(hash160)+"88ac"};
 if(version===5)return {type:"p2sh",scriptPubKeyHex:"a914"+hex(hash160)+"87"};
 throw new TypeError("Address is not a supported Bitcoin mainnet Base58 version");
}
function decodeBech32(address){
 if(address.length>90)throw new TypeError("Witness address exceeds 90 characters");
 if(address!==address.toLowerCase()&&address!==address.toUpperCase())throw new TypeError("Mixed-case witness address is invalid");
 const text=address.toLowerCase(),separator=text.lastIndexOf("1");
 if(separator<1||separator+7>text.length)throw new TypeError("Malformed witness address separator or checksum");
 const hrp=text.slice(0,separator);
 if(hrp!=="bc")throw new TypeError("Only Bitcoin mainnet witness addresses (bc1) are supported");
 const dataText=text.slice(separator+1),values=[];
 for(const c of dataText){const value=BECH32.indexOf(c);if(value<0)throw new TypeError("Invalid Bech32 character");values.push(value);}
 const check=polymod(expandHrp(hrp).concat(values));
 const data=values.slice(0,-6);
 if(data.length<1)throw new TypeError("Witness address has no version");
 const version=data[0];
 if(version>16)throw new TypeError("Invalid witness version");
 const expected=version===0?BECH32_CONST:BECH32M_CONST;
 if(check!==expected)throw new TypeError("Witness address checksum variant mismatch");
 const program=convertBits(data.slice(1),5,8,false);
 if(program.length<2||program.length>40)throw new TypeError("Witness program length must be 2–40 bytes");
 if(version===0&&program.length!==20&&program.length!==32)throw new TypeError("Witness v0 program must be 20 or 32 bytes");
 if(version===1&&program.length!==32)throw new TypeError("Taproot witness v1 program must be 32 bytes");
 if(version>1)throw new TypeError("Unsupported witness version for this Bitcoin mainnet miner");
 const opcode=version===0?0:0x50+version;
 const script=concatBytes(Uint8Array.of(opcode,program.length),program);
 return {type:version===0?(program.length===20?"p2wpkh":"p2wsh"):"p2tr",scriptPubKeyHex:hex(script)};
}
export async function decodeBitcoinAddress(address){
 if(typeof address!=="string"||address.length<14||address.length>90||address.trim()!==address)throw new TypeError("Bitcoin address must be a non-empty unpadded string");
 const normalized=address.toLowerCase();
 if(normalized.startsWith("tb1")||normalized.startsWith("bcrt1"))throw new TypeError("Only Bitcoin mainnet addresses are supported");
 const result=normalized.startsWith("bc1")?decodeBech32(address):await decodeBase58Check(address);
 return Object.freeze({address,network:"mainnet",type:result.type,scriptPubKeyHex:result.scriptPubKeyHex});
}
