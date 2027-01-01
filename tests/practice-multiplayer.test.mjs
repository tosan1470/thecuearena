import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import * as model from "../src/poolModel.mjs";
import { PracticeMatch, createPracticeApi } from "../backend/practice-server.mjs";
import { PHYSICS_DT, shotSpeed } from "../src/poolModel.mjs";

test("shared server simulation accepts a valid break and settles every ball", () => {
  const game = new PracticeMatch(0);
  assert.equal(game.phase, "waiting");
  game.begin(0);
  assert.equal(game.phase, "ready");
  assert.equal(game.cueBall.x, 295);
  assert.equal(game.balls.length, 15);
  assert.throws(() => game.act(2, { type: "shoot", epoch: 1, power: 100, angle: 0, spin: { x: 0, y: 0 } }, 1), /not your turn/);
  assert.throws(() => game.act(1, { type: "shoot", epoch: 1, power: 500, angle: 0, spin: { x: 0, y: 0 } }, 2), /Invalid shot/);
  game.act(1, { type: "shoot", epoch: 1, power: 100, angle: 0, spin: { x: 0, y: 0 } }, 3);
  assert.equal(game.phase, "moving");
  assert.equal(game.cueAnimShot.spd, shotSpeed(100, true));
  assert.throws(() => game.act(1, { type: "shoot", epoch: 1, power: 100, angle: 0, spin: { x: 0, y: 0 } }, 4), /not ready/);
  let t = 4;
  while (game.phase === "moving" && t < 25000) {
    t += 16.6667;
    game.advance(t);
    for (const b of [game.cueBall, ...game.balls]) {
      assert.ok(Number.isFinite(b.x + b.y + b.vx + b.vy));
    }
  }
  assert.notEqual(game.phase, "moving");
  assert.equal(game.shotLog.length, 1);
  assert.equal(game.shotLog[0].firstHit, 1);
  assert.equal(game.controlEpoch, 2);
  for (const b of [game.cueBall, ...game.balls]) if (b.active) {
    assert.equal(b.vx, 0); assert.equal(b.vy, 0);
  }
  assert.throws(() => game.act(game.currentPlayer, { type: "shoot", epoch: 1, power: 100, angle: 0, spin: { x: 0, y: 0 } }, t+1), /turn has changed/);
});

test("one server clock decides turns and validates ball-in-hand", () => {
  const game = new PracticeMatch(0);
  game.begin(0);
  game.advance(30001);
  assert.equal(game.currentPlayer, 2);
  assert.equal(game.controlEpoch, 2);
  game.startTurn(1, "Test scratch", { ballInHand: true, zone: { maxX: game.headX } });
  assert.equal(game.phase, "placing");
  assert.throws(() => game.act(1, {type: "place", epoch: game.controlEpoch, x: game.right, y: game.tY}, 30002), /valid cue-ball/);
  assert.throws(() => game.act(2, {type: "place", epoch: game.controlEpoch, x: game.headX, y: game.tY}, 30002), /not your turn/);
  game.act(1, {type: "place", epoch: game.controlEpoch, x: game.headX-30, y: game.tY}, 30002);
  assert.equal(game.phase,"ready");
  assert.equal(game.cueBall.x,game.headX-30);
});

test("aim preview is read-only, validated against the current seat and turn, and cleared on transitions", () => {
  const game = new PracticeMatch(0);
  assert.equal(game.snapshot("TEST",1,1).aimPreview,null);
  game.begin(0);
  const start = game.snapshot("TEST",2,2);
  assert.deepEqual(start.aimPreview,{angle:0,power:0});
  const aim = {type:"aim",epoch:game.controlEpoch,angle:-0.65,power:74};
  assert.throws(()=>game.act(2,aim,100),/not your turn/);
  assert.throws(()=>game.act(1,{...aim,angle:Infinity},100),/Invalid aim/);
  assert.throws(()=>game.act(1,{...aim,power:101},100),/Invalid aim/);
  game.act(1,aim,100);
  const preview=game.snapshot("TEST",3,2);
  assert.ok(Math.abs(preview.aimPreview.angle-aim.angle)<1e-12);
  assert.equal(preview.aimPreview.power,74);
  assert.deepEqual(preview.balls,start.balls);
  assert.equal(preview.phase,"ready");assert.equal(preview.controlEpoch,start.controlEpoch);
  assert.equal(game.deadline,30000);
  game.act(1,{...aim,power:0},110);
  assert.equal(game.snapshot("TEST",4,2).aimPreview.power,0);
  game.act(1,{type:"shoot",epoch:aim.epoch,power:100,angle:0,spin:{x:0,y:0}},120);
  assert.equal(game.snapshot("TEST",5,2).aimPreview,null);
  assert.throws(()=>game.act(1,aim,130),/not ready/);
  // A new turn gets its own default aiming line; an old preview can't leak.
  game.startTurn(1,"New turn");
  assert.throws(()=>game.act(1,aim,140),/turn has changed/);
  assert.equal(game.snapshot("TEST",6,2).aimPreview.power,0);
  game.startTurn(2,"Ball in hand",{ballInHand:true});
  assert.equal(game.snapshot("TEST",7,2).aimPreview,null);
  game.act(2,{type:"place",epoch:game.controlEpoch,x:game.headX,y:game.tY},150);
  assert.equal(game.snapshot("TEST",8,2).aimPreview.power,0);
});

test("two clients receive identical server state, each authenticated seat is enforced, and SSE updates", async () => {
  let now = 100000;
  const api = createPracticeApi({ now: () => now, autoTick: false });
  const server = createServer((req,res) => api.middleware(req,res));
  await new Promise(resolve => server.listen(0,"127.0.0.1",resolve));
  const base = "http://127.0.0.1:" + server.address().port + "/api/practice/rooms";
  const call = async (path, token, body) => {
    const res = await fetch(base+path,{method: body===undefined?"GET":"POST",headers:{
      ...(token?{Authorization:"Bearer "+token}:{}),...(body!==undefined?{"Content-Type":"application/json"}:{})},
      ...(body!==undefined?{body:JSON.stringify(body)}:{})});
    return {status:res.status,data:await res.json()};
  };
  const abort = new AbortController();
  let reader;
  try {
    const created=await call("",null,{});
    assert.equal(created.status,201);
    const one=created.data; assert.equal(one.seat,1); assert.equal(one.snapshot.phase,"waiting");
    const path="/"+one.roomId;
    assert.equal((await call(path+"/state","wrong-token")).status,401);
    const joined=await call(path+"/join",null,{});
    assert.equal(joined.status,200);
    const two=joined.data;assert.equal(two.seat,2);assert.notEqual(one.token,two.token);
    assert.equal(two.snapshot.phase,"ready");
    assert.equal((await call(path+"/join",null,{})).status,409);
    const stream=await fetch(base+path+"/events",{headers:{Authorization:"Bearer "+two.token},signal:abort.signal});
    assert.equal(stream.status,200);reader=stream.body.getReader();
    const first=await reader.read();assert.match(new TextDecoder().decode(first.value),/"phase":"ready"/);
    const aim={type:"aim",epoch:two.snapshot.controlEpoch,angle:0.35,power:67};
    assert.equal((await call(path+"/action",two.token,aim)).status,403);
    const aimAccepted=await call(path+"/action",one.token,aim);
    assert.equal(aimAccepted.status,200);
    assert.equal(aimAccepted.data.aimPreview.power,67);
    const aimFrame=await reader.read();
    assert.match(new TextDecoder().decode(aimFrame.value),/"aimPreview":\{"angle":[0-9.]+,"power":67\}/);
    const shot={type:"shoot",epoch:two.snapshot.controlEpoch,power:100,angle:0,spin:{x:0,y:0}};
    assert.equal((await call(path+"/action",two.token,shot)).status,403);
    assert.equal((await call(path+"/action",one.token,{...shot,power:101})).status,400);
    const accepted=await call(path+"/action",one.token,shot);assert.equal(accepted.status,200);assert.equal(accepted.data.phase,"moving");
    const frame=await reader.read();assert.match(new TextDecoder().decode(frame.value),/"phase":"moving"/);
    assert.equal((await call(path+"/action",one.token,shot)).status,409);
    let settled;
    for(let i=0;i<1500;i++){now+=16.6667;api.tick();if(i%30===0){const snap=await call(path+"/state",one.token);if(snap.data.phase!=="moving"){settled=snap.data;break}}}
    assert.ok(settled);
    const a=(await call(path+"/state",one.token)).data,b=(await call(path+"/state",two.token)).data;
    assert.deepEqual(a.balls,b.balls);assert.equal(a.turn,b.turn);assert.equal(a.controlEpoch,b.controlEpoch);
    assert.deepEqual(a.p1,b.p1);assert.deepEqual(a.p2,b.p2);
    assert.equal((await call(path+"/action",one.token,{...shot,epoch:1})).status,a.turn===1?409:403);
  } finally {
    abort.abort();if(reader) await reader.cancel().catch(()=>{});
    api.close();server.closeAllConnections?.();await new Promise(resolve=>server.close(resolve));
  }
});

test("waiting screen renders the remote cue and power without allowing input or echoing a preview", async () => {
  const source=readFileSync(new URL("../src/PoolGame.jsx",import.meta.url),"utf8");
  const sceneCode=source.slice(source.indexOf("    class PoolScene"),source.indexOf("    Object.assign(PoolScene.prototype"));
  const noop=()=>{};
  const graphics=new Proxy({}, {get:()=>()=>graphics});
  const image=(x,y)=>({x,y,active:true,visible:true,
    setPosition(x,y){this.x=x;this.y=y;return this;},
    setDepth(){return this;},setActive(v){this.active=v;return this;},
    setVisible(v){this.visible=v;return this;},setAlpha(){return this;},setScale(){return this;}});
  const Phaser={Scene:class {constructor(){this.add={graphics:()=>graphics,image};this.input={on:noop};}},
    Math:{Clamp:model.clamp}};
  const refs={onlineRef:{current:null},sceneRef:{current:null},spinRef:{current:{x:0,y:0}}};
  let ui={p1:{},p2:{}};
  const hooks={...refs,setUi:fn=>{ui=fn(ui);},resetSpin:noop,playBallHit:noop,playWallBounce:noop,playPocket:noop};
  const args={...model,Phaser,...hooks};
  const Scene=new Function(...Object.keys(args),sceneCode+
    "\nObject.assign(PoolScene.prototype,poolModel);return PoolScene;")(...Object.values(args));
  Scene.prototype.buildTable=noop;
  const game=new PracticeMatch(0);game.begin(0);
  let sent=0;
  const net={seat:2,connected:true,snapshot:game.snapshot("TEST",1,2),
    sendPreview:async()=>{sent++;},sendAction:async()=>{assert.fail("Waiting player must not send shots");}};
  refs.onlineRef.current=net;
  const view=new Scene();view.create();
  let drawn;
  const originalDraw=view.drawAim.bind(view);
  view.drawAim=(angle,power)=>{drawn={angle,power};originalDraw(angle,power);};
  assert.equal(view.canAim(),false);
  game.act(1,{type:"aim",epoch:game.controlEpoch,angle:0.7,power:80},50);
  net.snapshot=game.snapshot("TEST",2,2);
  for(let i=0;i<30;i++)view.networkStep(1/60);
  assert.ok(Math.abs(drawn.angle-0.7)<1e-5);
  assert.ok(Math.abs(drawn.power-80)<1e-3);
  assert.equal(ui.power,80);
  assert.equal(view.setShotPower(100,game.controlEpoch),false);
  assert.equal(view.shootFromMeter(100,game.controlEpoch),false);
  assert.equal(sent,0);
  game.act(1,{type:"shoot",epoch:game.controlEpoch,angle:0.7,power:80,spin:{x:0,y:0}},60);
  net.snapshot=game.snapshot("TEST",3,2);view.networkStep(1/60);
  assert.equal(view.remoteAim,null);assert.equal(ui.power,0);
  game.startTurn(2,"New turn");
  net.snapshot=game.snapshot("TEST",4,2);view.networkStep(1/60);
  assert.equal(view.canAim(),true);
  assert.equal(view.remoteAim,null);
  assert.equal(sent,1);
  await new Promise(resolve=>setImmediate(resolve));
  // A spectator observes either player but can never preview or submit controls.
  net.seat=null;net.spectator=true;net.snapshot=game.snapshot("TEST",5,2);
  view.networkStep(1/60);
  assert.equal(view.canAim(),false);
  game.act(2,{type:"aim",epoch:game.controlEpoch,angle:-.4,power:45},80);
  net.snapshot=game.snapshot("TEST",6,2);
  for(let i=0;i<30;i++)view.networkStep(1/60);
  assert.equal(ui.power,45);
  assert.equal(view.setShotPower(100,game.controlEpoch),false);
  assert.equal(view.shootFromMeter(100,game.controlEpoch),false);
  view.sendNetworkAction({type:"shoot",epoch:game.controlEpoch});
  assert.equal(sent,1);
  game.startTurn(1,"Ball in hand",{ballInHand:true});
  net.snapshot=game.snapshot("TEST",7,2);view.networkStep(1/60);
  assert.equal(view.canAim(),false);
  const x=view.cueBall.x;
  view.onDown({x:x+100,y:view.cueBall.y,id:1});
  assert.equal(view.cueBall.x,x);
  assert.equal(sent,1);
});

test("invited spectators never occupy player seats, see shared live state, and can stop watching", async () => {
  let now = 100000;
  const api = createPracticeApi({ now: () => now, autoTick: false });
  const server = createServer((req,res) => api.middleware(req,res));
  await new Promise(resolve => server.listen(0,"127.0.0.1",resolve));
  const base = "http://127.0.0.1:" + server.address().port + "/api/practice/rooms";
  const call = async (path, token, body) => {
    const res = await fetch(base+path,{method: body===undefined?"GET":"POST",headers:{
      ...(token?{Authorization:"Bearer "+token}:{}),...(body!==undefined?{"Content-Type":"application/json"}:{})},
      ...(body!==undefined?{body:JSON.stringify(body)}:{})});
    return {status:res.status,data:await res.json()};
  };
  const abort = new AbortController();
  let reader;
  try {
    const one=(await call("",null,{})).data;
    const path="/"+one.roomId;
    const watched=await call(path+"/watch",null,{});
    assert.equal(watched.status,200);
    const viewer=watched.data;
    assert.equal(viewer.role,"spectator");assert.equal(viewer.seat,null);
    assert.notEqual(viewer.token,one.token);
    assert.equal(viewer.snapshot.players,1);
    assert.equal(viewer.snapshot.phase,"waiting");
    assert.equal(viewer.snapshot.spectatorCount,1);
    const two=(await call(path+"/join",null,{})).data;
    assert.equal(two.seat,2);
    assert.equal(two.snapshot.players,2);
    assert.equal(two.snapshot.phase,"ready");
    assert.equal(two.snapshot.spectatorCount,1);
    assert.equal((await call(path+"/join",null,{})).status,409);
    const stream=await fetch(base+path+"/events",{headers:{Authorization:"Bearer "+viewer.token},signal:abort.signal});
    assert.equal(stream.status,200);
    reader=stream.body.getReader();
    let pending="";
    const decode=new TextDecoder();
    async function frame(predicate) {
      while (true) {
        const cut=pending.indexOf("\n\n");
        if(cut>=0){
          const frame=pending.slice(0,cut);pending=pending.slice(cut+2);
          if(frame.startsWith("data: ")) {
            const snap=JSON.parse(frame.slice(6));
            if(predicate(snap))return snap;
          }
        }else{
          const r=await reader.read();
          assert.equal(r.done,false);
          pending+=decode.decode(r.value,{stream:true});
        }
      }
    }
    await frame(snap=>snap.phase==="ready");
    const epoch=two.snapshot.controlEpoch;
    const aim={type:"aim",epoch,angle:.24,power:85};
    const shot={type:"shoot",epoch,angle:0,power:100,spin:{x:0,y:0}};
    for(const action of [aim,shot,{type:"place",epoch,x:295,y:300}]) {
      assert.equal((await call(path+"/action",viewer.token,action)).status,403);
    }
    const validAim=await call(path+"/action",one.token,aim);
    assert.equal(validAim.status,200);
    const aimed=await frame(snap=>snap.aimPreview?.power===85);
    assert.deepEqual(aimed.balls,validAim.data.balls);
    assert.equal(aimed.turn,1);
    assert.equal((await call(path+"/action",one.token,shot)).status,200);
    await frame(snap=>snap.phase==="moving");
    for(let i=0;i<1800;i++){now+=16.6667;api.tick();if(i%30===0&&(await call(path+"/state",viewer.token)).data.phase!=="moving")break;}
    const a=(await call(path+"/state",one.token)).data;
    const b=(await call(path+"/state",two.token)).data;
    const v=(await call(path+"/state",viewer.token)).data;
    assert.notEqual(v.phase,"moving");
    assert.deepEqual(a,v);assert.deepEqual(b,v); // Same immutable frame, no extra poll broadcasts.
    assert.equal(v.spectatorCount,1);
    assert.equal((await call(path+"/leave",one.token,{})).status,403);
    assert.equal((await call(path+"/leave",viewer.token,{})).data.spectatorCount,0);
    assert.equal((await call(path+"/state",viewer.token)).status,401);
    assert.equal((await call(path+"/state",one.token)).data.players,2);
    // Refresh/reconnect uses the original seat token even with a full room.
    assert.equal((await call(path+"/state",two.token)).status,200);
    assert.equal((await call(path+"/join",null,{})).status,409);
    const returning=(await call(path+"/watch",null,{})).data;
    assert.equal(returning.snapshot.spectatorCount,1);
    now+=15001; api.tick();
    assert.equal((await call(path+"/state",one.token)).data.spectatorCount,0);
    assert.equal((await call(path+"/state",returning.token)).data.spectatorCount,1);
    now+=120001;api.tick();
    assert.equal((await call(path+"/state",returning.token)).status,401);
  } finally {
    abort.abort();if(reader) await reader.cancel().catch(()=>{});
    api.close();server.closeAllConnections?.();await new Promise(resolve=>server.close(resolve));
  }
});

test("room chat validates sender, caps history, and synchronizes messages without affecting play", async () => {
  let now = 100000;
  const api=createPracticeApi({now:()=>now,autoTick:false});
  const server=createServer((req,res)=>api.middleware(req,res));
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  const base="http://127.0.0.1:"+server.address().port+"/api/practice/rooms";
  const call=async(path,token,body)=>{
    const r=await fetch(base+path,{method:body===undefined?"GET":"POST",
      headers:{...(token?{Authorization:"Bearer "+token}:{}),...(body!==undefined?{"Content-Type":"application/json"}:{})},
      ...(body!==undefined?{body:JSON.stringify(body)}:{})});
    return {status:r.status,data:await r.json()};
  };
  try {
    const one=(await call("",null,{})).data;
    const path="/"+one.roomId;
    const two=(await call(path+"/join",null,{})).data;
    const viewer=(await call(path+"/watch",null,{})).data;
    const initial=two.snapshot;
    assert.equal((await call(path+"/chat",viewer.token,{message:"not allowed"})).status,403);
    assert.equal((await call(path+"/chat","bad",{message:"not allowed"})).status,401);
    for(const message of [" ","a".repeat(241),"line\nbreak",null]) {
      assert.equal((await call(path+"/chat",one.token,{message})).status,400);
    }
    const sent=await call(path+"/chat",two.token,{message:"  Nice break!  ",seat:1});
    assert.equal(sent.status,200);
    assert.deepEqual(sent.data.chat,[{id:1,seat:2,message:"Nice break!",time:now}]);
    assert.deepEqual(sent.data.balls,initial.balls);
    assert.equal(sent.data.controlEpoch,initial.controlEpoch);
    assert.equal(sent.data.turn,initial.turn);
    assert.equal((await call(path+"/chat",two.token,{message:"Too soon"})).status,429);
    assert.equal((await call(path+"/chat",one.token,{message:"Thanks!"})).status,200);
    const first=(await call(path+"/state",one.token)).data;
    assert.deepEqual((await call(path+"/state",viewer.token)).data.chat,first.chat);
    for(let i=0;i<45;i++){
      now+=1000;
      assert.equal((await call(path+"/chat",one.token,{message:"Message "+i})).status,200);
    }
    const final=(await call(path+"/state",viewer.token)).data;
    assert.equal(final.chat.length,40);
    assert.equal(final.chat[0].message,"Message 5");
    assert.equal(final.chat.at(-1).message,"Message 44");
    assert.equal(final.chat.at(-1).seat,1);
    assert.equal(JSON.stringify(final).includes(viewer.token),false);
    // A different room cannot see the chat or use these credentials.
    const other=(await call("",null,{})).data;
    assert.deepEqual(other.snapshot.chat,[]);
    assert.equal((await call("/"+other.roomId+"/state",one.token)).status,401);
  } finally {
    api.close();server.closeAllConnections?.();await new Promise(resolve=>server.close(resolve));
  }
});

test("camera sharing is explicit, seat-bound, read-only for viewers, and stores only the newest short-lived frame", async () => {
  let now=100000;
  const api=createPracticeApi({now:()=>now,autoTick:false});
  const server=createServer((req,res)=>api.middleware(req,res));
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  const base="http://127.0.0.1:"+server.address().port+"/api/practice/rooms";
  const call=async(path,token,body)=>{
    const r=await fetch(base+path,{method:body===undefined?"GET":"POST",
      headers:{...(token?{Authorization:"Bearer "+token}:{}),...(body!==undefined?{"Content-Type":"application/json"}:{})},
      ...(body!==undefined?{body:JSON.stringify(body)}:{})});
    return {status:r.status,data:await r.json()};
  };
  // Synthetic JPEG envelopes, never real player photos.
  const image="data:image/jpeg;base64,"+Buffer.from([255,216,10,255,217]).toString("base64");
  const image2="data:image/jpeg;base64,"+Buffer.from([255,216,11,255,217]).toString("base64");
  try {
    const one=(await call("",null,{})).data;
    const path="/"+one.roomId+"/camera";
    const two=(await call("/"+one.roomId+"/join",null,{})).data;
    const viewer=(await call("/"+one.roomId+"/watch",null,{})).data;
    assert.equal((await call(path,null)).status,401);
    assert.deepEqual((await call(path,viewer.token)).data,{1:{live:false,id:0},2:{live:false,id:0}});
    assert.equal((await call(path,viewer.token,{type:"start"})).status,403);
    const started=(await call(path,one.token,{type:"start"})).data;
    assert.equal((await call(path,viewer.token)).data[1].live,false);
    assert.equal((await call(path,two.token,{type:"stop",generation:started.generation})).status,409);
    assert.equal((await call(path,one.token,{type:"frame",generation:started.generation,image:"data:image/svg+xml;base64,AAAA"})).status,400);
    const frame=(await call(path,one.token,{type:"frame",generation:started.generation,image})).data;
    assert.ok(frame.id>0);
    const watched=(await call(path,viewer.token)).data;
    assert.deepEqual(watched[1],{live:true,id:frame.id,image});
    assert.deepEqual(watched[2],{live:false,id:0});
    assert.deepEqual((await call(path+"?p1="+frame.id,viewer.token)).data[1],{live:true,id:frame.id});
    assert.equal((await call(path,viewer.token,{type:"frame",generation:started.generation,image})).status,403);
    assert.equal((await call(path,one.token,{type:"frame",generation:started.generation,image})).status,429);
    now+=200;api.tick();
    const update=(await call(path,one.token,{type:"frame",generation:started.generation,image:image2})).data;
    assert.ok(update.id>frame.id);
    assert.equal((await call(path,viewer.token)).data[1].image,image2);
    const state=(await call("/"+one.roomId+"/state",viewer.token)).data;
    assert.equal(JSON.stringify(state).includes(image2),false);
    assert.equal(JSON.stringify(state).includes(started.generation),false);
    const started2=(await call(path,two.token,{type:"start"})).data;
    assert.equal((await call(path,two.token,{type:"frame",generation:started2.generation,image})).status,200);
    assert.equal((await call(path,viewer.token)).data[2].live,true);
    assert.equal((await call(path,one.token,{type:"stop",generation:started.generation})).status,200);
    assert.equal((await call(path,viewer.token)).data[1].live,false);
    assert.equal((await call(path,viewer.token)).data[2].live,true);
    assert.equal((await call(path,one.token,{type:"frame",generation:started.generation,image})).status,409);
    const newStart=(await call(path,one.token,{type:"start"})).data;
    assert.notEqual(newStart.generation,started.generation);
    assert.equal((await call(path,one.token,{type:"stop",generation:started.generation})).status,409);
    assert.equal((await call(path,one.token,{type:"frame",generation:newStart.generation,image})).status,200);
    now+=4501;api.tick();
    assert.deepEqual((await call(path,viewer.token)).data,{1:{live:false,id:0},2:{live:false,id:0}});
  } finally {
    api.close();server.closeAllConnections?.();await new Promise(resolve=>server.close(resolve));
  }
});
