import {spawnSync} from "node:child_process";
import {mkdtempSync,rmSync,readFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
function run(command,args,label){
 const result=spawnSync(command,args,{encoding:"utf8"});
 if(result.error)throw new Error(label+": "+result.error.message);
 if(result.status!==0)throw new Error(label+" failed (exit "+result.status+")\n"+result.stdout+"\n"+result.stderr);
 return result.stdout;
}
const dir=mkdtempSync(join(tmpdir(),"mini-miner-native-"));
try{
 const binary=join(dir,"sha256d-test");
 run("cc",["-std=c11","-O2","-Wall","-Wextra","-Werror","native/sha256d-arm64.c","tests/native/sha256d-arm64-test.c","-o",binary],"Native SHA256d host compile");
 const result=spawnSync(binary,[],{encoding:"utf8"});
 if(result.error||result.status!==0)throw new Error("Native SHA256d Genesis vector failed\n"+result.stdout+"\n"+result.stderr);
 process.stdout.write(result.stdout);
 const clang=spawnSync("clang",["--version"],{encoding:"utf8"});
 if(clang.error||clang.status!==0)throw new Error("Clang is required to cross-compile the ARMv8 SHA-2 backend");
 const assembly=join(dir,"sha256d-arm64.s");
 run("clang",["-target","aarch64-none-elf","-march=armv8-a+sha2","-ffreestanding","-O3","-Wall","-Wextra","-Werror","-Wno-unused-function","-S","native/sha256d-arm64.c","-o",assembly],"ARMv8 SHA-2 cross compile");
 const asm=readFileSync(assembly,"utf8");
 for(const instruction of ["sha256h","sha256h2","sha256su0","sha256su1"]){
  if(!asm.includes(instruction))throw new Error("ARMv8 assembly did not contain "+instruction);
 }
 process.stdout.write("ARMv8 SHA-2 assembly contains SHA256H/H2/SU0/SU1 instructions.\n");
}finally{
 rmSync(dir,{recursive:true,force:true});
}
