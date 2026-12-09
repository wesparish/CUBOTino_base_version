import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { planRobot } from '../web/core.mjs';

test('C++ firmware core and browser planner agree on executable programs',()=>{
  const dir=mkdtempSync(join(tmpdir(),'cubotino-core-'));
  try {
    const binary=join(dir,'test-core');
    execFileSync('c++',['-std=c++17','-Wall','-Wextra','-Werror','-fsanitize=address,undefined',
      '-fno-omit-frame-pointer','-Ifirmware/include','tests/native/core.cpp','-o',binary],{stdio:'pipe'});
    execFileSync(binary,[],{stdio:'pipe'});
    for(const algorithm of ["R U R' U' F2 D",'U2 D2 R2 L2 F2 B2',"L' B' D' F' R' U'"]) {
      const {program}=planRobot(algorithm);
      execFileSync(binary,[program],{stdio:'pipe'});
    }
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
