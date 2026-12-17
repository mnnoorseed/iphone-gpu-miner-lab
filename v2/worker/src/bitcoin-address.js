const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const BECH32 = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const GENERATORS = [0x3b6a57b2,0x26508e6d,0x1ea119fa,0x3d4233dd,0x2a1462b3];

function decodeBase58(value) {
  let n=0n;
  for (const c of value) {
    const digit=BASE58.indexOf(c);
    if (digit<0) return null;
    n=n*58n+BigInt(digit);
  }
  const body=[];
  while(n>0n){body.unshift(Number(n&255n));n>>=8n;}
  let leading=0;
  while(leading<value.length&&value[leading]==="1")leading++;
  return Uint8Array.from([...new Array(leading).fill(0),...body]);
}

function bech32Polymod(values) {
  let chk=1;
  for(const value of values){
    const top=chk>>>25;
    chk=((chk&0x1ffffff)<<5)^value;
    for(let i=0;i<5;i++)if((top>>>i)&1)chk^=GENERATORS[i];
  }
  return chk>>>0;
}

function validBech32Address(address) {
  if(address.length<14||address.length>90)return false;
  if(address!==address.toLowerCase()&&address!==address.toUpperCase())return false;
  const value=address.toLowerCase(),pos=value.lastIndexOf("1");
  if(pos<1||pos+7>value.length)return false;
  const hrp=value.slice(0,pos);
  if(hrp!=="bc")return false;
  const chars=[...value.slice(pos+1)],data=[];
  for(const c of chars){const n=BECH32.indexOf(c);if(n<0)return false;data.push(n);}
  const expanded=[...hrp].map(c=>c.charCodeAt(0)>>5).concat([0],[...hrp].map(c=>c.charCodeAt(0)&31));
  const checksum=bech32Polymod(expanded.concat(data));
  if(checksum!==1&&checksum!==0x2bc830a3)return false;
  const version=data[0];
  if(version>16)return false;
  const words=data.slice(1,-6);
  let acc=0,bits=0;
  const program=[];
  for(const word of words){
    if(word<0||word>31)return false;
    acc=(acc<<5)|word;bits+=5;
    while(bits>=8){bits-=8;program.push((acc>>bits)&255);}
  }
  if(bits>=5||((acc<<(8-bits))&255)!==0)return false;
  if(program.length<2||program.length>40)return false;
  if(version===0)return checksum===1&&(program.length===20||program.length===32);
  return checksum===0x2bc830a3;
}

export async function isValidBitcoinMainnetAddress(address, subtle=globalThis.crypto?.subtle) {
  if(typeof address!=="string"||!subtle)return false;
  const value=address.trim();
  if(value!==address||value.length<14||value.length>90)return false;
  if(value.startsWith("bc1")||value.startsWith("BC1"))return validBech32Address(value);
  if(!/^[13]/.test(value))return false;
  const decoded=decodeBase58(value);
  if(!decoded||decoded.length!==25)return false;
  if(decoded[0]!==0&&decoded[0]!==5)return false;
  const payload=decoded.slice(0,21),checksum=decoded.slice(21);
  const first=await subtle.digest("SHA-256",payload);
  const second=new Uint8Array(await subtle.digest("SHA-256",first));
  return checksum.every((byte,index)=>byte===second[index]);
}
