import {spawnSync} from "node:child_process";
import {createHash} from "node:crypto";
import {mkdtempSync,rmSync,readFileSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
function run(command,args,label){
 const result=spawnSync(command,args,{encoding:"utf8"});
 if(result.error)throw new Error(label+": "+result.error.message);
 if(result.status!==0)throw new Error(label+" failed (exit "+result.status+")\n"+result.stdout+"\n"+result.stderr);
 return result.stdout;
}
function sha256d(bytes){
 const first=createHash("sha256").update(bytes).digest();
 return createHash("sha256").update(first).digest();
}
function makeVectors(count){
 let state=0x6d696e69;
 const next=()=>{state^=state<<13;state^=state>>>17;state^=state<<5;return state>>>0;};
 const vectors=[];
 for(let n=0;n<count;n++){
  const prefix=Buffer.alloc(76);
  for(let i=0;i<prefix.length;i++)prefix[i]=next()&255;
  const nonce=next();
  const header=Buffer.concat([prefix,Buffer.from([nonce&255,(nonce>>>8)&255,(nonce>>>16)&255,(nonce>>>24)&255])]);
  vectors.push({prefix,nonce,digest:sha256d(header)});
 }
 return vectors;
}
function cArray(bytes){return Array.from(bytes,b=>"0x"+b.toString(16).padStart(2,"0")).join(",");}
function makeDifferentialTest(vectors){
 const rows=vectors.map(v=>` {{${cArray(v.prefix)}},0x${v.nonce.toString(16).padStart(8,"0")}u,{${cArray(v.digest)}}}`).join(",\n");
 return `#include "sha256d-arm64.h"
#include <stdio.h>
#include <string.h>
typedef struct { uint8_t prefix[76]; uint32_t nonce; uint8_t expected[32]; } Vector;
static const Vector vectors[]={
${rows}
};
int main(void){
 uint8_t actual[32],reference[32];uint32_t midstate[8];
 for(unsigned i=0;i<sizeof(vectors)/sizeof(vectors[0]);i++){
  const Vector *v=&vectors[i];
  if(mini_miner_sha256d_midstate(v->prefix,midstate)!=0)return 2;
  if(mini_miner_sha256d_header_with_midstate(midstate,v->prefix+64,v->nonce,actual)!=0)return 3;
  if(memcmp(actual,v->expected,32)!=0){fprintf(stderr,"midstate differential mismatch at vector %u\\n",i);return 4;}
  if(mini_miner_sha256d_header(v->prefix,v->nonce,reference)!=0||memcmp(reference,v->expected,32)!=0){fprintf(stderr,"one-shot differential mismatch at vector %u\\n",i);return 5;}
 }
 printf("native SHA256d differential test passed: %u independent Node crypto vectors; ARMv8 SHA-2 path=%s\\n",
  (unsigned)(sizeof(vectors)/sizeof(vectors[0])),mini_miner_sha256d_uses_arm_sha2()?"enabled":"portable");
 return 0;
}
`;
}
const dir=mkdtempSync(join(tmpdir(),"mini-miner-native-"));
try{
 const binary=join(dir,"sha256d-test");
 run("cc",["-std=c11","-O2","-Wall","-Wextra","-Werror","native/sha256d-arm64.c","tests/native/sha256d-arm64-test.c","-o",binary],"Native SHA256d Genesis compile");
 const genesis=spawnSync(binary,[],{encoding:"utf8"});
 if(genesis.error||genesis.status!==0)throw new Error("Native SHA256d Genesis vector failed\n"+genesis.stdout+"\n"+genesis.stderr);
 process.stdout.write(genesis.stdout);
 const vectors=makeVectors(64);
 const source=join(dir,"sha256d-differential.c");
 writeFileSync(source,makeDifferentialTest(vectors));
 const differential=join(dir,"sha256d-differential");
 run("cc",["-std=c11","-O2","-Wall","-Wextra","-Werror","-Inative","native/sha256d-arm64.c",source,"-o",differential],"Native SHA256d differential compile");
 const tested=spawnSync(differential,[],{encoding:"utf8"});
 if(tested.error||tested.status!==0)throw new Error("Native SHA256d differential test failed\n"+tested.stdout+"\n"+tested.stderr);
 process.stdout.write(tested.stdout);
 const clang=spawnSync("clang",["--version"],{encoding:"utf8"});
 if(clang.error||clang.status!==0)throw new Error("Clang is required to cross-compile the ARMv8 SHA-2 backend");
 const assembly=join(dir,"sha256d-arm64.s");
 run("clang",["-target","aarch64-none-elf","-march=armv8-a+sha2","-ffreestanding","-O3","-Wall","-Wextra","-Werror","-Wno-unused-function","-S","native/sha256d-arm64.c","-o",assembly],"ARMv8 SHA-2 cross compile");
 const asm=readFileSync(assembly,"utf8");
 for(const instruction of ["sha256h","sha256h2","sha256su0","sha256su1"]){
  if(!asm.includes(instruction))throw new Error("ARMv8 assembly did not contain "+instruction);
 }
 process.stdout.write("ARMv8 SHA-2 assembly contains SHA256H/H2/SU0/SU1 instructions.\\n");
}finally{
 rmSync(dir,{recursive:true,force:true});
}
