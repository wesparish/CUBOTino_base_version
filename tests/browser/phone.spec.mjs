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

test('disconnect rejects in-flight BLE request and reconnect restores controls',async({page})=>{
  await installMockRobot(page);
  await page.goto('/');
  await page.getByRole('button',{name:'Connect robot',exact:true}).click();
  await expect(page.locator('#robot-status')).toContainText('Connected');
  await page.evaluate(()=>{window.__robotDropCmd='hello';});
  await page.getByRole('button',{name:'Read robot settings'}).click();
  await expect.poll(()=>page.evaluate(()=>window.__requests.length)).toBe(2);
  await page.evaluate(()=>window.__disconnectRobot());
  await expect(page.locator('#message')).toContainText('disconnected');
  await expect(page.locator('#home')).toBeDisabled();
  await page.evaluate(()=>{window.__robotDropCmd=null;});
  await page.getByRole('button',{name:'Connect robot',exact:true}).click();
  await expect(page.locator('#robot-status')).toContainText('Connected');
  await expect(page.locator('#home')).toBeEnabled();
});

test('unacknowledged BLE command times out without retrying movement',async({page})=>{
  await installMockRobot(page);
  await page.goto('/');
  await page.getByRole('button',{name:'Connect robot',exact:true}).click();
  await expect(page.locator('#robot-status')).toContainText('Connected');
  await page.clock.install();
  await page.evaluate(()=>{window.__robotDropCmd='jog';});
  await page.getByRole('button',{name:'Move selected servo'}).click();
  await expect.poll(()=>page.evaluate(()=>window.__requests.filter(r=>r.cmd==='jog').length)).toBe(1);
  await page.clock.fastForward(10001);
  await expect(page.locator('#message')).toContainText('did not acknowledge jog');
  await expect(page.locator('#robot-status')).toContainText('Disconnected');
  expect(await page.evaluate(()=>window.__requests.filter(r=>r.cmd==='jog').length)).toBe(1);
});

test('calibration errors are shown and movement tests require home/calibration',async({page})=>{
  await installMockRobot(page);
  await page.goto('/');
  await page.getByRole('button',{name:'Connect robot',exact:true}).click();
  await expect(page.locator('#robot-status')).toContainText('Connected');
  await expect(page.locator('#test-flip')).toBeDisabled();
  await page.locator('#setting-lidOpen').fill('499');
  await page.getByRole('button',{name:'Save settings to robot'}).click();
  await expect(page.locator('#message')).toContainText('500–2500');
  expect(await page.evaluate(()=>window.__requests.filter(r=>r.cmd==='config').length)).toBe(0);
  await page.locator('#setting-lidOpen').fill('1180');
  await page.evaluate(()=>{window.__robotFailCmd='config';});
  await page.getByRole('button',{name:'Save settings to robot'}).click();
  await expect(page.locator('#message')).toContainText('Robot rejected command');
  await page.evaluate(()=>{window.__robotFailCmd=null;});
  await page.getByRole('button',{name:'Save settings to robot'}).click();
  await page.getByRole('button',{name:'Mark calibration complete'}).click();
  await expect(page.locator('#test-flip')).toBeDisabled();
  await page.getByRole('button',{name:'Open lid + home holder'}).click();
  await expect(page.locator('#test-flip')).toBeEnabled();
  await page.getByRole('button',{name:'Test one flip'}).click();
  await expect(page.locator('#robot-status')).toContainText('moving');
  await expect(page.locator('#test-flip')).toBeDisabled();
  await page.getByRole('button',{name:'STOP / release'}).click();
  await expect(page.locator('#robot-status')).toContainText('stopped');
});

test('flip settling dwell loads, validates, saves, and reads back from the robot',async({page})=>{
  await installMockRobot(page);
  await page.goto('/');
  await expect(page.locator('#setting-settleMs')).toBeDisabled();
  await page.getByRole('button',{name:'Connect robot',exact:true}).click();
  await expect(page.locator('#setting-settleMs')).toHaveValue('750');
  await expect(page.locator('#setting-settleMs')).toBeEnabled();
  await expect(page.locator('#settle-help')).toContainText('lifter below holder');
  await page.locator('#setting-settleMs').fill('5001');
  await page.getByRole('button',{name:'Save settings to robot'}).click();
  await expect(page.locator('#message')).toContainText('0–5000');
  expect(await page.evaluate(()=>window.__requests.filter(r=>r.cmd==='config').length)).toBe(0);
  await page.locator('#setting-settleMs').fill('1000');
  await page.getByRole('button',{name:'Save settings to robot'}).click();
  await expect.poll(()=>page.evaluate(()=>window.__requests.filter(r=>r.cmd==='config').length)).toBe(1);
  expect(await page.evaluate(()=>window.__requests.find(r=>r.cmd==='config').settings.settleMs)).toBe(1000);
  await page.locator('#setting-settleMs').fill('500');
  await page.getByRole('button',{name:'Read robot settings'}).click();
  await expect(page.locator('#setting-settleMs')).toHaveValue('1000');
  await page.locator('#setting-settleMs').fill('0');
  await page.getByRole('button',{name:'Save settings to robot'}).click();
  await expect.poll(()=>page.evaluate(()=>window.__requests.filter(r=>r.cmd==='config').at(-1).settings.settleMs)).toBe(0);
});

test('new webpage saves original fields to older firmware without sending unsupported dwell',async({page})=>{
  await installMockRobot(page,{legacySettings:true});
  await page.goto('/');
  await page.getByRole('button',{name:'Connect robot',exact:true}).click();
  await expect(page.locator('#setting-settleMs')).toBeDisabled();
  await expect(page.locator('#settle-help')).toContainText('firmware v0.1.2');
  await page.locator('#setting-lidOpen').fill('1200');
  await page.getByRole('button',{name:'Save settings to robot'}).click();
  await expect.poll(()=>page.evaluate(()=>window.__requests.filter(r=>r.cmd==='config').length)).toBe(1);
  const values=await page.evaluate(()=>window.__requests.find(r=>r.cmd==='config').settings);
  expect(values.lidOpen).toBe(1200);
  expect(values).not.toHaveProperty('settleMs');
  expect(Object.keys(values)).toHaveLength(14);
});

test('acceleration slider saves without discarding known position or calibration',async({page})=>{
  await installMockRobot(page);await page.goto('/');
  const slider=page.locator('#setting-lidAccel');
  await expect(slider).toHaveAttribute('type','range');await expect(slider).toBeDisabled();
  await page.getByRole('button',{name:'Connect robot',exact:true}).click();
  await expect(slider).toBeEnabled();await expect(slider).toHaveValue('6000');
  await page.getByRole('button',{name:'Mark calibration complete'}).click();
  await page.getByRole('button',{name:'Open lid + home holder'}).click();
  await expect(page.locator('#test-flip')).toBeEnabled();
  await slider.focus();await slider.press('Home');
  await expect(slider).toHaveValue('0');
  await expect(page.locator('#acceleration-value')).toContainText('Off');
  await slider.press('ArrowRight');await expect(slider).toHaveValue('500');
  await expect(page.locator('#acceleration-value')).toContainText('500 µs/s²');
  await page.getByRole('button',{name:'Save settings to robot'}).click();
  await expect.poll(()=>page.evaluate(()=>window.__requests.filter(r=>r.cmd==='config').at(-1)?.settings.lidAccel)).toBe(500);
  await expect(page.locator('#test-flip')).toBeEnabled();
  await expect(page.locator('#robot-status')).toContainText('calibrated');
  await page.getByRole('button',{name:'Test one flip'}).click();
  await expect(slider).toBeDisabled();
  await page.evaluate(()=>window.__finishTest());
  await expect(slider).toBeEnabled();await expect(page.locator('#test-flip')).toBeEnabled();
  // Mechanical-position edits still invalidate tracking and calibration.
  await page.locator('#setting-lidClose').fill('1570');
  await page.getByRole('button',{name:'Save settings to robot'}).click();
  await expect(page.locator('#test-flip')).toBeDisabled();
  await expect(page.locator('#robot-status')).toContainText('calibration needed');
});

test('completed flips can repeat without homing but STOP invalidates testing position',async({page})=>{
  await installMockRobot(page);await page.goto('/');
  await page.getByRole('button',{name:'Connect robot',exact:true}).click();
  await page.getByRole('button',{name:'Mark calibration complete'}).click();
  await page.getByRole('button',{name:'Open lid + home holder'}).click();
  for(let n=0;n<3;n++) {
    await expect(page.locator('#test-flip')).toBeEnabled();
    await page.getByRole('button',{name:'Test one flip'}).click();
    await expect(page.locator('#test-flip')).toBeDisabled();
    await page.evaluate(()=>window.__finishTest());
    await expect(page.locator('#solution-status')).toContainText('Movement test complete');
  }
  const requests=await page.evaluate(()=>window.__requests);
  expect(requests.filter(r=>r.cmd==='home')).toHaveLength(1);
  expect(requests.filter(r=>r.cmd==='test')).toHaveLength(3);
  await expect(page.locator('#run')).toBeDisabled();
  await page.getByRole('button',{name:'STOP / release'}).click();
  await expect(page.locator('#test-flip')).toBeDisabled();
  await page.getByRole('button',{name:'Open lid + home holder'}).click();
  await expect(page.locator('#test-flip')).toBeEnabled();
  await page.getByRole('button',{name:'Disconnect',exact:true}).click();
  await page.getByRole('button',{name:'Connect robot',exact:true}).click();
  await expect(page.locator('#test-flip')).toBeDisabled();
});

test('single-direction controls disable at travel limits and enable the return direction',async({page})=>{
  await installMockRobot(page);await page.goto('/');
  await page.getByRole('button',{name:'Connect robot',exact:true}).click();
  await page.getByRole('button',{name:'Mark calibration complete'}).click();
  await page.getByRole('button',{name:'Open lid + home holder'}).click();
  async function perform(id) {
    await page.locator(id).click();await expect(page.locator('#robot-status')).toContainText('moving');
    await page.evaluate(()=>window.__finishTest());
    await expect(page.locator('#robot-status')).toContainText('tested');
  }
  await perform('#test-spinCW');
  await expect(page.locator('#test-spinCW')).toBeDisabled();
  await expect(page.locator('#test-layerCW')).toBeDisabled();
  await expect(page.locator('#test-spinCCW')).toBeEnabled();
  await expect(page.locator('#robot-status')).toContainText('holder 90°');
  await perform('#test-spin'); // Out-and-back remains valid from the CW edge.
  await expect(page.locator('#robot-status')).toContainText('holder 90°');
  await perform('#test-spinCCW');await perform('#test-layerCCW');
  await expect(page.locator('#robot-status')).toContainText('holder -90°');
  await expect(page.locator('#test-spinCCW')).toBeDisabled();
  await expect(page.locator('#test-layerCCW')).toBeDisabled();
  await expect(page.locator('#test-layerCW')).toBeEnabled();
  expect(await page.evaluate(()=>window.__requests.filter(r=>r.cmd==='home').length)).toBe(1);
});

test('v0.1.2 firmware retains dwell support but does not receive acceleration or single-step tests',async({page})=>{
  await installMockRobot(page,{previousSettings:true});await page.goto('/');
  await page.getByRole('button',{name:'Connect robot',exact:true}).click();
  await expect(page.locator('#setting-settleMs')).toBeEnabled();
  await expect(page.locator('#setting-lidAccel')).toBeDisabled();
  await page.getByRole('button',{name:'Save settings to robot'}).click();
  await expect.poll(()=>page.evaluate(()=>window.__requests.filter(r=>r.cmd==='config').length)).toBe(1);
  const values=await page.evaluate(()=>window.__requests.find(r=>r.cmd==='config').settings);
  expect(Object.keys(values)).toHaveLength(15);expect(values.settleMs).toBe(750);expect(values).not.toHaveProperty('lidAccel');
  await page.getByRole('button',{name:'Mark calibration complete'}).click();
  await page.getByRole('button',{name:'Open lid + home holder'}).click();
  await expect(page.locator('#test-flip')).toBeEnabled();
  await expect(page.locator('#test-spinCW')).toBeDisabled();
  await page.getByRole('button',{name:'Test one flip'}).click();await page.evaluate(()=>window.__finishTest());
  await expect(page.locator('#test-flip')).toBeDisabled();
});
