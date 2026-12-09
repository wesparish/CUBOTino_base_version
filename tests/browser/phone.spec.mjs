import { test, expect } from '@playwright/test';
import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);
const Cube=require('../../web/vendor/cube.js');
import { installMockRobot } from './mock-robot.mjs';

test('mobile interface captures a face and solves using a real worker',async({page})=>{
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto('/');
  await expect(page.locator('.sticker')).toHaveCount(54);
  await expect(page.locator('#run')).toBeDisabled();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.getByRole('button',{name:'Load solved cube (demo)'}).click();
  await page.getByRole('button',{name:'Validate & solve on phone'}).click();
  await expect(page.locator('#solution')).toHaveText('(already solved)');
  await page.getByRole('button',{name:'Open rear camera'}).click();
  await expect(page.locator('#capture')).toBeEnabled();
  await page.getByRole('button',{name:'Capture face',exact:true}).click();
  await expect(page.locator('#captured')).toContainText('U (1/6)');
  await expect(page.locator('#face')).toHaveValue('R');
  await page.getByRole('button',{name:'Close camera'}).click();
  await expect(page.locator('#capture')).toBeDisabled();
  await page.getByText('Paste a 54-letter cube state').click();
  await page.locator('#facelets').fill(new Cube().move("R U R' U' F2 D").asString());
  await page.getByRole('button',{name:'Apply state',exact:true}).click();
  await page.getByRole('button',{name:'Validate & solve on phone'}).click();
  await expect(page.locator('#solution-status')).toContainText('Verified locally.',{timeout:45000});
  const solution=await page.locator('#solution').textContent();
  expect(new Cube().move("R U R' U' F2 D").move(solution).isSolved()).toBe(true);
  await expect(page.locator('#run')).toBeDisabled();
  expect(errors).toEqual([]);
});

test('six real video captures classify to a known scrambled cube',async({page})=>{
  const state=new Cube().move("R U R' U' F2 D").asString();
  await page.addInitScript(({state})=>{
    const canvas=document.createElement('canvas'); canvas.width=640;canvas.height=480;
    const colors={U:'#f8f8f8',R:'#d21919',F:'#19a536',D:'#f5dc15',L:'#ef7710',B:'#163fce'};
    window.__paintCameraFace=index=>{
      const ctx=canvas.getContext('2d');ctx.fillStyle='#222';ctx.fillRect(0,0,640,480);
      const side=480*.72,x0=80+(480-side)/2,y0=(480-side)/2;
      for(let i=0;i<9;i++) {
        ctx.fillStyle=colors[state[index*9+i]];
        ctx.fillRect(x0+(i%3)*side/3+3,y0+Math.floor(i/3)*side/3+3,side/3-6,side/3-6);
      }
    };
    window.__paintCameraFace(0);
    navigator.mediaDevices.getUserMedia=async()=>{
      const stream=canvas.captureStream(0);
      setInterval(()=>{
        const ctx=canvas.getContext('2d');
        ctx.fillStyle='#222';ctx.fillRect(0,0,1,1);
        stream.getVideoTracks()[0]?.requestFrame();
      },50);
      return stream;
    };
  },{state});
  await page.goto('/');
  await page.getByRole('button',{name:'Open rear camera'}).click();
  await expect(page.locator('#capture')).toBeEnabled();
  for(let i=0;i<6;i++) {
    await page.evaluate(i=>window.__paintCameraFace(i),i);
    // Allow a frame from the generated camera stream to reach the video.
    await page.waitForTimeout(150);
    await page.getByRole('button',{name:'Capture face',exact:true}).click();
  }
  await expect(page.locator('#captured')).toContainText('(6/6)');
  await page.getByRole('button',{name:'Classify six faces'}).click();
  await expect(page.locator('#facelets')).toHaveValue(state);
  await page.getByRole('button',{name:'Validate & solve on phone'}).click();
  await expect(page.locator('#solution-status')).toContainText('Verified locally.',{timeout:45000});
  await page.getByRole('button',{name:'Close camera'}).click();
});

test('solver cancellation leaves interface reusable',async({page})=>{
  await page.goto('/');
  await page.getByRole('button',{name:'Load scrambled cube (demo)'}).click();
  await page.getByRole('button',{name:'Validate & solve on phone'}).click();
  await page.getByRole('button',{name:'Cancel calculation'}).click();
  await expect(page.locator('#message')).toContainText('cancelled');
  await expect(page.locator('#solve')).toBeEnabled();
  await page.getByRole('button',{name:'Load solved cube (demo)'}).click();
  await page.getByRole('button',{name:'Validate & solve on phone'}).click();
  await expect(page.locator('#solution')).toHaveText('(already solved)');
});

test('BLE upload is ordered, acknowledged, gated by home/calibration, and cannot be repeated',async({page})=>{
  await installMockRobot(page);
  await page.goto('/');
  await page.getByRole('button',{name:'Connect robot',exact:true}).click();
  await expect(page.locator('#robot-status')).toContainText('Connected');
  await page.getByRole('button',{name:'Load scrambled cube (demo)'}).click();
  await page.getByRole('button',{name:'Validate & solve on phone'}).click();
  await expect(page.locator('#solution-status')).toContainText('Verified locally.',{timeout:45000});
  await expect(page.locator('#run')).toBeDisabled();
  await page.getByRole('button',{name:'Mark calibration complete'}).click();
  await expect(page.locator('#run')).toBeDisabled();
  await page.getByRole('button',{name:'Open lid + home holder'}).click();
  await expect(page.locator('#run')).toBeEnabled();
  await page.locator('#run').click();
  await expect(page.locator('#robot-status')).toContainText('moving');
  await expect(page.locator('#run')).toBeDisabled();
  const requests=await page.evaluate(()=>window.__requests);
  const cmds=requests.map(r=>r.cmd);
  expect(cmds.indexOf('begin')).toBeLessThan(cmds.indexOf('data'));
  expect(cmds.indexOf('data')).toBeLessThan(cmds.indexOf('commit'));
  expect(cmds.indexOf('commit')).toBeLessThan(cmds.indexOf('start'));
  expect(cmds.filter(cmd=>cmd==='start')).toHaveLength(1);
  expect(await page.evaluate(()=>window.__writes.every(n=>n<=20))).toBe(true);
  await page.getByRole('button',{name:'STOP / release'}).click();
  await expect(page.locator('#robot-status')).toContainText('stopped');
  await expect(page.locator('#run')).toBeDisabled();
  await page.getByRole('button',{name:'Disconnect',exact:true}).click();
  await expect(page.locator('#robot-status')).toContainText('Disconnected');
});

test('BLE rejects incompatible firmware without issuing movement',async({page})=>{
  await installMockRobot(page,{badProtocol:true});
  await page.goto('/');
  await page.getByRole('button',{name:'Connect robot',exact:true}).click();
  await expect(page.locator('#message')).toContainText('protocol mismatch');
  expect(await page.evaluate(()=>window.__requests.map(r=>r.cmd))).toEqual(['hello']);
  await expect(page.locator('#run')).toBeDisabled();
});

test('bad scans produce actionable errors and edits invalidate solutions',async({page})=>{
  await page.goto('/');
  await page.getByRole('button',{name:'Validate & solve on phone'}).click();
  await expect(page.locator('#message')).toContainText('54 stickers');
  await page.getByRole('button',{name:'Classify six faces'}).click();
  await expect(page.locator('#message')).toContainText('Capture all six faces');
  await page.getByRole('button',{name:'Load solved cube (demo)'}).click();
  await page.getByRole('button',{name:'Validate & solve on phone'}).click();
  await expect(page.locator('#solution-status')).toContainText('Verified locally.');
  await page.locator('#paint').selectOption('R');
  await page.locator('#face-U button').first().click();
  await expect(page.locator('#solution-status')).toContainText('Cube changed');
  await expect(page.locator('#solution')).toHaveText('');
  await page.getByRole('button',{name:'Validate & solve on phone'}).click();
  await expect(page.locator('#message')).toContainText('exactly 9');
});
