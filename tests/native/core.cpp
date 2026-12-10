#include "RobotCore.h"
#include <cassert>
#include <iostream>
#include <limits>
#include <vector>

using namespace cubotino;
struct Output { Servo servo; int us; };
struct FakeIO : IO {
  std::vector<Output> writes;
  std::vector<std::string> events;
  void write(Servo servo, int us) override {
    assert(us == 0 || (us >= kMinUs && us <= kMaxUs));
    writes.push_back({servo, us});
  }
  void event(const char* name) override { events.emplace_back(name); }
};
void finish(Engine& engine, uint32_t start = 0) {
  for (uint32_t elapsed = 0; engine.busy() && elapsed < 1000000; elapsed += 50)
    engine.tick(start + elapsed);
  assert(!engine.busy());
}
void prepare(Engine& engine) {
  // Discrete sequencing tests assert exact step times; profile dynamics have
  // separate tests below and CLI planner integration explicitly enables them.
  engine.config.lidAccel = 0;
  engine.calibrated = true; assert(!engine.home()); finish(engine); assert(engine.homed);
}

void tests() {
  static_assert(kLidPin == 23 && kCubePin == 22, "Do not reverse this build's wiring");
  {
    Config c;
    assert(!validateConfig(c));
    for (const auto& f : kFields) {
      Config low = c, high = c;
      low.*(f.member) = f.min - 1; high.*(f.member) = f.max + 1;
      assert(validateConfig(low)); assert(validateConfig(high));
    }
    c.lidClose = c.lidOpen; assert(validateConfig(c));
    c = Config{}; c.cubeCCW = c.cubeHome; assert(validateConfig(c));
    c = Config{}; c.cubeHome = 560; assert(validateConfig(c));
    c = Config{}; c.lidOpen = 1490; c.lidRelease = 100; assert(validateConfig(c));
    c = Config{}; c.homeExtra = 200; c.cubeHome = 600; assert(validateConfig(c));
    const Config original;
    std::size_t index=0;
    for(const auto& field:kFields) {
      Config changed=original; changed.*(field.member)+=1;
      assert(samePositions(original,changed)==(index++>=9));
    }
  }
  {
    assert(checksum("hello") == 0x4f9f2cabu);
    assert(validateProgram("")); assert(validateProgram("RR")); assert(validateProgram("ss"));
    assert(validateProgram("FA")); assert(validateProgram(std::string(2049, 'F')));
    assert(!validateProgram("RrSsFrR")); assert(!validateProgram(std::string(2048, 'F')));
    Upload u;
    assert(u.append(0,"F")); assert(u.commit()); assert(u.begin(0,0));
    assert(!u.begin(3,checksum("RrF"))); assert(!u.append(0,"R"));
    assert(u.append(0,"r")); assert(!u.active);
    assert(!u.begin(3,checksum("RrF"))); assert(!u.append(0,"RrF")); assert(!u.commit());
    assert(u.append(3,"F")); assert(u.commit());
    u.clear(); assert(!u.committed); assert(u.data.empty());
    assert(!u.begin(2,checksum("RR"))); assert(!u.append(0,"RR")); assert(u.commit());
    assert(!u.active);
    assert(!u.begin(1,0)); assert(!u.append(0,"F")); assert(u.commit());
    assert(!u.begin(2,checksum("F"))); assert(!u.append(0,"F")); assert(u.commit());
    assert(!u.begin(1,checksum("F"))); assert(u.append(0,"FF"));
    assert(!u.begin(100,0)); assert(u.append(0,std::string(81,'F')));
  }
  {
    LineReader<8> reader;
    for (const char c : std::string("hello")) assert(reader.push(c) == LineReader<8>::Waiting);
    assert(reader.push('\n') == LineReader<8>::Complete);
    assert(std::string(reader.buffer.data()) == "hello");
    for (int i = 0; i < 7; i++) reader.push('x');
    assert(reader.push('x') == LineReader<8>::Oversized);
    reader.push('F'); assert(reader.push('\n') == LineReader<8>::Waiting);
    reader.push('o'); reader.push('k'); reader.push('\r');
    assert(reader.push('\n') == LineReader<8>::Complete);
    assert(std::string(reader.buffer.data()) == "ok");
  }
  {
    FakeIO io; Engine e(io);
    e.tick(0); e.tick(100000); assert(io.writes.empty()); // boot is motionless
    assert(e.start("F")); assert(!e.homed);
    assert(!e.jog(Servo::Lid,1500)); assert(e.home()); assert(e.jog(Servo::Cube,1500));
    finish(e); assert(!e.homed);
    assert(e.jog(Servo::Lid,499)); assert(e.jog(Servo::Cube,2501));
    assert(!e.center()); finish(e);
    assert(io.writes[io.writes.size()-2].us == 1500 && io.writes.back().us == 1500);
  }
  {
    FakeIO io; Engine e(io);
    assert(!e.home()); e.tick(0);
    assert(io.writes.size() == 1 && io.writes[0].servo == Servo::Lid);
    e.tick(e.config.lidMs - 1); assert(io.writes.size() == 1);
    e.tick(e.config.lidMs); assert(io.writes.size() == 2 && io.writes[1].servo == Servo::Cube);
    e.tick(e.config.lidMs + e.config.spinMs); assert(e.homed && !e.busy());
    assert(e.start("F")); // still requires calibration even after home
    e.calibrated = true;
    assert(e.start("RR")); assert(e.homed && !e.busy()); // rejected atomically, no movement
    assert(!e.start("F")); finish(e);
    assert(e.done == 1 && io.events.back() == "complete");
    assert(!e.homed); assert(e.start("F")); // consumed physical starting orientation
  }
  {
    FakeIO io; Engine e(io); prepare(e); io.writes.clear();
    assert(!e.start("Rr")); finish(e);
    const auto& c = e.config;
    const std::vector<int> expected = {
      c.lidClose,c.lidClose-c.lidRelease,c.cubeCW,c.cubeCW-c.sideRelease,c.lidOpen,
      c.lidClose,c.lidClose-c.lidRelease,c.cubeHome-c.homeExtra,c.cubeHome,c.lidOpen};
    assert(io.writes.size() == expected.size());
    for (std::size_t i=0;i<expected.size();++i) assert(io.writes[i].us == expected[i]);
    assert(e.done == 2);
    prepare(e); io.writes.clear(); assert(!e.start("rR")); finish(e);
    assert(io.writes[2].us == c.cubeCCW);
    assert(io.writes[7].us == c.cubeHome+c.homeExtra);
  }
  {
    FakeIO io; Engine e(io); prepare(e); io.writes.clear();
    assert(!e.start("SsF")); finish(e);
    assert(io.writes.size()==9);
    assert(io.writes[1].us==e.config.cubeCW-e.config.sideRelease);
    assert(io.writes[3].us==e.config.cubeHome);
    assert(io.writes[4].servo==Servo::Lid && io.writes[4].us==e.config.lidFlip);
    assert(io.writes[5].us==e.config.lidOpen);
    assert(io.writes[6].us==e.config.lidClose);
    assert(io.writes[7].us==e.config.lidClose-e.config.lidRelease);
    assert(io.writes[8].us==e.config.lidOpen);
  }
  {
    // Regression: a flip followed by a spin must square/release the cube and
    // fully reopen the lid before the holder gets any rotation command.
    FakeIO io; Engine e(io); prepare(e); io.writes.clear();
    e.config.lidFlip=600; e.config.lidClose=1570; e.config.lidOpen=1200;
    e.config.lidRelease=20;
    assert(!e.start("FS"));
    uint32_t now=0;
    e.tick(now); assert(io.writes.size()==1 && io.writes.back().us==600);
    now+=e.config.flipMs;
    e.tick(now-1); assert(io.writes.size()==1);
    e.tick(now); assert(io.writes.back().us==1200);
    now+=e.config.lidMs+e.config.settleMs;
    e.tick(now-1); assert(io.writes.size()==2 && io.writes.back().us==1200);
    e.tick(now); assert(io.writes.size()==3 && io.writes.back().us==1570);
    now+=e.config.lidMs;
    e.tick(now); assert(io.writes.back().us==1550);
    now+=e.config.releaseMs;
    e.tick(now); assert(io.writes.back().us==1200);
    now+=e.config.lidMs;
    e.tick(now); // F completes; S explicitly holds lid open before spinning.
    assert(e.done==1 && io.writes.size()==6);
    for(const auto& write:io.writes) assert(write.servo==Servo::Lid);
    now+=e.config.lidMs;
    e.tick(now-1); assert(io.writes.size()==6);
    e.tick(now); assert(io.writes.size()==7 && io.writes.back().servo==Servo::Cube);
    finish(e,now); assert(e.done==2 && io.events.back()=="complete");
  }
  {
    // STOP during flip, seating, release, or reopening must also prevent the
    // queued spin. No later tick may restart it.
    const Config config;
    const uint32_t beforeSpin=config.flipMs+3*config.lidMs+config.settleMs+config.releaseMs;
    for(uint32_t at=0;at<beforeSpin;at+=50) {
      FakeIO io; Engine e(io); prepare(e); io.writes.clear();
      assert(!e.start("FS"));
      for(uint32_t now=0;now<=at;now+=50) e.tick(now);
      e.stop(); const auto count=io.writes.size();
      e.tick(at+100000);
      assert(io.writes.size()==count && !e.busy() && !e.homed);
      for(const auto& write:io.writes)
        assert(write.servo!=Servo::Cube || write.us==0);
    }
  }
  {
    // Zero removes only the extra dwell; the lifter still retracts and is given
    // travel time. A long dwell and millis wrap must not allow an early close.
    for(const int dwell : {0,500,750,1000,5000}) {
      FakeIO io; Engine e(io); prepare(e); io.writes.clear(); e.config.settleMs=dwell;
      assert(!e.start("F"));
      const uint32_t start=std::numeric_limits<uint32_t>::max()-500;
      e.tick(start);
      const uint32_t retracted=start+e.config.flipMs;
      e.tick(retracted); assert(io.writes.size()==2 && io.writes.back().us==e.config.lidOpen);
      const uint32_t closing=retracted+e.config.lidMs+dwell;
      e.tick(closing-1); assert(io.writes.size()==2);
      e.tick(closing); assert(io.writes.size()==3 && io.writes.back().us==e.config.lidClose);
      finish(e,closing); assert(e.done==1);
    }
  }
  {
    // Abort at every phase of a layer-turn pair. No tick can restart the queue.
    for(uint32_t at=0;at<7500;at+=50) {
      FakeIO io; Engine e(io); prepare(e);
      assert(!e.start("RrF"));
      for(uint32_t now=0;now<=at;now+=50) e.tick(now);
      e.stop(); const auto count=io.writes.size();
      assert(io.writes[count-1].us==0 && io.writes[count-2].us==0);
      e.tick(at+100000); assert(io.writes.size()==count && !e.busy() && !e.homed);
      assert(e.start("F"));
    }
  }
  {
    // Velocity and acceleration bounds are measured independently from finite
    // differences of the analytic trajectory, in both directions and for short
    // triangle / long trapezoid moves. Integer targets stay monotonic/bounded.
    for(const int accel:{500,6000,50000}) for(const int distance:{20,370,970,2000})
      for(const int direction:{-1,1}) {
        MotionProfile p;
        const int from=direction>0?500:2500, to=from+direction*distance;
        p.begin(from,to,accel);
        assert(p.sample(0)==from && p.sample(p.durationMs())==to);
        int previous=from;
        for(uint32_t ms=1;ms<=p.durationMs();++ms) {
          const int current=p.sample(ms);
          assert(direction*(current-previous)>=0);
          assert(current>=500 && current<=2500); previous=current;
          const double velocity=(p.position(ms)-p.position(ms-1))*1000;
          assert(std::abs(velocity)<=MotionProfile::kMaxVelocity+0.001);
          if(ms>1) {
            const double before=(p.position(ms-1)-p.position(ms-2))*1000;
            assert(std::abs(velocity-before)*1000<=accel+0.01);
          }
        }
        assert(p.sample(p.durationMs()+1000)==to);
      }
  }
  {
    // Engine emits small intermediate targets, honors 20ms updates, and waits
    // after arrival. STOP aborts the profile rather than ramping down to a stop.
    FakeIO io; Engine e(io); prepare(e); io.writes.clear(); e.config.lidAccel=6000;
    assert(!e.jog(Servo::Lid,1570));
    const uint32_t start=std::numeric_limits<uint32_t>::max()-100;
    e.tick(start); assert(io.writes.empty());
    e.tick(start+19); assert(io.writes.empty());
    e.tick(start+20); assert(io.writes.size()==1 && io.writes.back().us>e.config.lidOpen && io.writes.back().us<1570);
    e.stop(); const auto stopped=io.writes.size();
    e.tick(start+100000); assert(io.writes.size()==stopped && !e.positionKnown);
    // Re-engaging after release has no measured position: first target is direct.
    assert(!e.jog(Servo::Lid,1200));e.tick(0);assert(io.writes.back().us==1200);
    finish(e);
    io.writes.clear();assert(!e.jog(Servo::Lid,1570));
    MotionProfile p;p.begin(1200,1570,6000);
    e.tick(0); e.tick(p.durationMs());
    assert(io.writes.back().us==1570 && e.busy());
    e.tick(p.durationMs()+999);assert(e.busy());
    e.tick(p.durationMs()+1000);assert(!e.busy());
    assert(!e.positionKnown);
  }
  {
    // A slow trajectory must finish before the open-position dwell even starts.
    FakeIO io; Engine e(io); prepare(e); io.writes.clear(); e.config.lidAccel=6000;
    assert(!e.startTest("F"));
    MotionProfile up,down;
    up.begin(e.config.lidOpen,e.config.lidFlip,6000);
    down.begin(e.config.lidFlip,e.config.lidOpen,6000);
    e.tick(0);e.tick(up.durationMs());
    const uint32_t retractAt=up.durationMs()+e.config.flipMs;
    e.tick(retractAt);e.tick(retractAt+down.durationMs());
    const auto atOpen=io.writes.size();assert(io.writes.back().us==e.config.lidOpen);
    const uint32_t closeAt=retractAt+down.durationMs()+e.config.lidMs+e.config.settleMs;
    e.tick(closeAt-1);assert(io.writes.size()==atOpen);
    e.tick(closeAt);assert(io.writes.size()==atOpen); // starts ramp, no jump to close
    e.tick(closeAt+20);assert(io.writes.back().us>e.config.lidOpen && io.writes.back().us<e.config.lidClose);
    finish(e,closeAt+20);assert(e.positionKnown && !e.homed && io.events.back()=="tested");
  }
  {
    FakeIO io; Engine e(io);
    assert(e.startTest("F"));prepare(e);
    for(int n=0;n<5;++n) {assert(!e.startTest("F"));finish(e);assert(e.positionKnown && !e.homed && e.holderPosition()==0);}
    assert(!e.startTest("S"));finish(e);assert(e.holderPosition()==1);
    auto count=io.writes.size();assert(e.startTest("S"));assert(e.startTest("R"));assert(io.writes.size()==count);
    // Out/back can be reversed at the CW edge and returns to its starting point.
    assert(!e.startTest("sS"));finish(e);assert(e.holderPosition()==1);
    assert(!e.startTest("s"));finish(e);assert(e.holderPosition()==0);
    assert(!e.startTest("r"));finish(e);assert(e.holderPosition()==-1);
    count=io.writes.size();assert(e.startTest("s"));assert(e.startTest("r"));assert(io.writes.size()==count);
    assert(!e.startTest("R"));finish(e);assert(e.holderPosition()==0);
    assert(e.start("F")); // Test moves do not establish a solver's cube orientation.
    e.stop();assert(!e.positionKnown && e.startTest("F"));
    prepare(e);assert(!e.jog(Servo::Lid,1200));finish(e);assert(e.startTest("F"));
    prepare(e);e.invalidatePosition();assert(e.startTest("F"));
    assert(validateProgram("S",1));assert(!validateProgram("s",1));
    assert(validateProgram("s",-1));assert(!validateProgram("S",-1));
    assert(validateProgram("F",2));
  }
  {
    // The timer arithmetic must keep working through the 49-day millis wrap.
    FakeIO io; Engine e(io); assert(!e.home());
    finish(e,std::numeric_limits<uint32_t>::max()-300);
    assert(e.homed && io.events.back()=="homed");
  }
  std::cout << "Native core assertions passed: config, upload, framing, boot, motion, abort, timer wrap\n";
}
int main(int argc, char** argv) {
  if (argc == 2) {
    FakeIO io; Engine e(io); prepare(e);e.config.lidAccel=6000;
    if (const char* error = e.start(argv[1])) { std::cerr << error; return 1; }
    finish(e);
    assert(e.done == std::strlen(argv[1]));
  } else tests();
}
