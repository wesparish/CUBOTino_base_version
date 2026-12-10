export async function installMockRobot(page, options={}) {
  await page.addInitScript(({badProtocol=false,legacySettings=false,previousSettings=false}={})=>{
    const service='e35b1000-75bb-4e92-87c0-10aabeef0001';
    const state={calibrated:false,homed:false,busy:false,done:0,total:0};
    if(!legacySettings && !previousSettings) Object.assign(state,{positionKnown:false,holderPosition:0});
    const settings={lidOpen:1180,lidClose:1500,lidFlip:650,lidRelease:0,cubeHome:1500,cubeCCW:550,cubeCW:2450,sideRelease:50,homeExtra:50,lidMs:800,flipMs:1000,spinMs:1100,rotateMs:1200,releaseMs:200};
    if(!legacySettings) settings.settleMs=750;
    if(!legacySettings && !previousSettings) settings.lidAccel=6000;
    const tx=new EventTarget();
    tx.startNotifications=async()=>tx;
    let input='', program='', expected=0, hash=0, committed=false, testEnd=0;
    window.__requests=[]; window.__writes=[];
    function notify(message) {
      const bytes=new TextEncoder().encode(JSON.stringify({...message,state:{...state}})+'\n');
      for(let i=0;i<bytes.length;i+=17) {
        tx.value=new DataView(bytes.slice(i,i+17).buffer);
        tx.dispatchEvent(new Event('characteristicvaluechanged'));
      }
    }
    window.__robotNotify=notify;
    window.__finishTest=()=>{
      state.busy=false;
      if('positionKnown' in state) {state.positionKnown=true;state.holderPosition=testEnd;}
      notify({event:'positionKnown' in state ? 'tested' : 'complete'});
    };
    const rx={writeValueWithResponse:async bytes=>{
      window.__writes.push(bytes.length);
      input+=new TextDecoder().decode(bytes);
      if(!input.endsWith('\n')) return;
      const req=JSON.parse(input); input=''; window.__requests.push(req);
      if(window.__robotDropCmd===req.cmd) return;
      const reply={id:req.id};
      if(window.__robotFailCmd===req.cmd) {reply.error='Robot rejected command';notify(reply);return;}
      if(req.cmd==='hello') Object.assign(reply,{protocol:badProtocol?99:1,settings});
      else if(req.cmd==='config') {
        const positionKeys=['lidOpen','lidClose','lidFlip','lidRelease','cubeHome','cubeCCW','cubeCW','sideRelease','homeExtra'];
        if(positionKeys.some(k=>req.settings[k]!==settings[k])) {
          state.calibrated=false;state.homed=false;
          if('positionKnown' in state) state.positionKnown=false;
        }
        Object.assign(settings,req.settings);reply.settings=settings;
      }
      else if(req.cmd==='calibrated') state.calibrated=true;
      else if(req.cmd==='home') {
        state.homed=true;
        if('positionKnown' in state) {state.positionKnown=true;state.holderPosition=0;}
      }
      else if(req.cmd==='jog') {state.homed=false;if('positionKnown' in state) state.positionKnown=false;}
      else if(req.cmd==='begin') {program='';committed=false;expected=req.length;hash=req.hash;}
      else if(req.cmd==='data') {
        if(req.offset!==program.length) reply.error='offset mismatch';
        else program+=req.data;
      } else if(req.cmd==='commit') {
        let actual=0x811c9dc5;
        for(const c of program) actual=Math.imul(actual^c.charCodeAt(0),0x01000193)>>>0;
        if(program.length!==expected || actual!==hash) reply.error='bad program';
        else committed=true;
      } else if(req.cmd==='start') {
        if(!committed || !state.homed || !state.calibrated) reply.error='not ready';
        else {state.busy=true;state.homed=false;state.total=program.length;if('positionKnown' in state) state.positionKnown=false;}
      } else if(req.cmd==='test') {
        const known=state.positionKnown??state.homed, pos=state.holderPosition??0;
        const direction=req.move.endsWith('CCW')?-1:req.move.endsWith('CW')?1:0;
        testEnd=pos+direction;
        if(!known || !state.calibrated || Math.abs(testEnd)>1) reply.error='not ready';
        else {
          state.busy=true;state.homed=false;state.total=['spin','layer'].includes(req.move)?2:1;
          if('positionKnown' in state) state.positionKnown=false;
        }
      } else if(req.cmd==='stop') {
        state.busy=false;state.homed=false;committed=false;reply.event='stopped';
        if('positionKnown' in state) state.positionKnown=false;
      }
      notify(reply);
    }};
    const device=new EventTarget(); device.name='CUBOTino-test';
    device.gatt={
      connected:false,
      connect:async()=>{
        device.gatt.connected=true;
        return {getPrimaryService:async uuid=>{
          if(uuid!==service) throw Error('wrong service UUID');
          return {getCharacteristic:async uuid=>{
            if(uuid===service.replace('1000','1001')) return rx;
            if(uuid===service.replace('1000','1002')) return tx;
            throw Error('wrong characteristic UUID');
          }};
        }};
      },
      disconnect:()=>{
        if(device.gatt.connected) {
          device.gatt.connected=false;
          state.busy=false;state.homed=false;committed=false;
          if('positionKnown' in state) state.positionKnown=false;
          device.dispatchEvent(new Event('gattserverdisconnected'));
        }
      }
    };
    window.__disconnectRobot=()=>device.gatt.disconnect();
    Object.defineProperty(navigator,'bluetooth',{configurable:true,value:{requestDevice:async()=>device}});
  },options);
}
