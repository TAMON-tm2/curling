// カーリング：CPU と 3 エンド対戦。引っぱって投げ、すべっている間は画面をこすってスイープする
import React, { useEffect, useRef, useState } from 'react';
import { Dimensions, PanResponder, Pressable, StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, G, Line, Rect } from 'react-native-svg';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { StatusBar } from 'expo-status-bar';
import { LangToggle, useDocTitle, useLang } from './lang';

const KEY = 'curling:v1';
const CW = 36; // シートの幅（単位）
const CH = 88; // シートの長さ
const R = 1.45; // ストーンの半径
const HX = 18; // ハウスの中心
const HY = 22;
const HOUSE = [10, 6.6, 3.3, 1.0];
const BACK = 12; // バックライン（これを完全に越えたら除外）
const HOG = 46; // ホッグライン（越えなかったら除外）
const RX = 18; // 投げる位置
const RY = 80;
const DEC = 8; // ふつうの減速
const DEC_SWEEP = 5; // スイープ中の減速
const CURL_K = 1.3; // 曲がりの強さ
const E = 0.9; // ストーン同士の反発
const VMIN = 14;
const VMAX = 38;
const MAXDRAG = 150; // いちばん強く投げるのに引っぱる長さ（画面の点）
const ENDS = 3;
const PER = 4; // 1 エンドに 1 チームが投げる数
const P_TEE = (Math.sqrt(2 * DEC * (RY - HY)) - VMIN) / (VMAX - VMIN); // ティーまでちょうど届く強さ

const scr = Dimensions.get('window');
const VW = Math.min(scr.width - 24, ((scr.height - 270) * CW) / CH);
const VH = (VW * CH) / CW;

const other = (t) => (t === 'me' ? 'cpu' : 'me');
const distH = (s) => Math.hypot(s.x - HX, s.y - HY);

// ハウスに入っているストーンを中心に近い順に
function houseOrder(stones) {
  return stones.filter((s) => distH(s) <= HOUSE[0] + R).sort((a, b) => distH(a) - distH(b));
}

// エンドの得点：いちばん近いチームが、相手のいちばん近いストーンより内側にある数だけ点を取る
function scoreEnd(stones) {
  const h = houseOrder(stones);
  if (!h.length) return { team: null, pts: 0 };
  let pts = 0;
  for (const s of h) { if (s.team !== h[0].team) break; pts++; }
  return { team: h[0].team, pts };
}

// 1 コマ進める。返り値：まだ動いているか
function step(stones, dt, sweeping) {
  const n = 4;
  const h = dt / n;
  for (let k = 0; k < n; k++) {
    for (const s of stones) {
      const sp = Math.hypot(s.vx, s.vy);
      if (sp <= 0) continue;
      const sw = sweeping && s.thrown;
      if (s.curl) {
        const a = CURL_K * (sw ? 0.5 : 1) * (0.4 + 0.6 * (1 - Math.min(1, sp / VMAX)));
        // 進む向きに対して直角（curl が + なら右）へ曲げる
        const px = -s.vy / sp, py = s.vx / sp;
        s.vx += px * s.curl * a * h;
        s.vy += py * s.curl * a * h;
      }
      const sp2 = Math.hypot(s.vx, s.vy);
      const ns = Math.max(0, sp2 - (sw ? DEC_SWEEP : DEC) * h);
      s.vx *= sp2 > 0 ? ns / sp2 : 0;
      s.vy *= sp2 > 0 ? ns / sp2 : 0;
      s.x += s.vx * h;
      s.y += s.vy * h;
    }
    for (let i = 0; i < stones.length; i++) {
      for (let j = i + 1; j < stones.length; j++) {
        const a = stones[i], b = stones[j];
        const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy);
        if (d >= 2 * R || d < 1e-6) continue;
        const nx = dx / d, ny = dy / d;
        const push = (2 * R - d) / 2;
        a.x -= nx * push; a.y -= ny * push; b.x += nx * push; b.y += ny * push;
        const rel = (a.vx - b.vx) * nx + (a.vy - b.vy) * ny;
        if (rel > 0) {
          const jm = ((1 + E) / 2) * rel;
          a.vx -= jm * nx; a.vy -= jm * ny; b.vx += jm * nx; b.vy += jm * ny;
          a.curl = 0; b.curl = 0; a.hit = true; b.hit = true;
        }
      }
    }
    for (const s of stones) {
      if (s.x - R < 0 || s.x + R > CW || s.y + R < BACK || s.y > CH) s.out = true;
    }
    for (let i = stones.length - 1; i >= 0; i--) if (stones[i].out) stones.splice(i, 1);
  }
  let moving = false;
  for (const s of stones) {
    if (Math.hypot(s.vx, s.vy) < 0.05) { s.vx = 0; s.vy = 0; } else moving = true;
  }
  return moving;
}

// CPU の作戦：相手が一番ならはじき出す、そうでなければハウスの中心へ
function cpuPlan(stones) {
  const h = houseOrder(stones);
  let tx, ty, v;
  if (h.length && h[0].team === 'me') {
    tx = h[0].x; ty = h[0].y; v = 34;
  } else if (h.length && h[0].team === 'cpu' && Math.random() < 0.4) {
    tx = HX + (Math.random() - 0.5) * 6; ty = HY + 16; // ガードを置く
    v = Math.sqrt(2 * DEC * Math.hypot(tx - RX, ty - RY));
  } else {
    tx = HX + (Math.random() - 0.5) * 4; ty = HY + (Math.random() - 0.5) * 4;
    v = Math.sqrt(2 * DEC * Math.hypot(tx - RX, ty - RY));
  }
  const ang = Math.atan2(ty - RY, tx - RX) + (Math.random() - 0.5) * 0.045;
  v *= 1 + (Math.random() - 0.5) * 0.07;
  return { vx: Math.cos(ang) * v, vy: Math.sin(ang) * v };
}

// 投げ方で性格診断（上から順に当てはまったものになる）
// 各投：p 強さ、aim 狙う秒数、curl 曲げた向き、sweep スイープ秒数、hit 他のストーンに当てた、house ハウスに残った、out 奥か横へ出た、short ホッグライン手前
const TYPES = [
  { name: '熱血スイーパー', emoji: '🧹', test: (m) => m.sweep >= 1.5,
    text: 'すべっている間、全力でこすり続けました。最後まであきらめずに力を出し切る努力家です。',
    en: ['Passionate Sweeper', 'You swept with everything you had. A hard worker who never gives up until the very end.'] },
  { name: '攻めのショットメーカー', emoji: '💥', test: (m) => m.hit >= 0.5,
    text: '相手のストーンにどんどん当てにいきました。待つより自分から動いて流れを変える、積極的な人です。',
    en: ['Aggressive Shot-Maker', "You kept going after the other stones. You don't wait around — you make your own momentum."] },
  { name: '正確な職人', emoji: '🎯', test: (m) => m.house >= 0.75,
    text: '投げたストーンがしっかりハウスに残りました。狙ったところへきちんと届ける、仕事がていねいな人です。',
    en: ['Precision Craftsperson', 'Your stones stayed in the house. You deliver exactly where you aim, with careful work.'] },
  { name: '突き抜ける情熱家', emoji: '🚀', test: (m) => m.out >= 0.5 || m.p >= P_TEE + 0.12,
    text: '勢いあまって奥まで行きがちでした。気持ちが前に出る、エネルギーにあふれた人です。',
    en: ['Unstoppable Enthusiast', 'Your stones tended to fly past the house. Your energy and drive always push forward.'] },
  { name: '石橋をたたく慎重派', emoji: '🪨', test: (m) => m.short >= 0.5 || m.p <= P_TEE - 0.1,
    text: '控えめな強さで投げていました。やりすぎるより足りないほうを選ぶ、手堅い人です。',
    en: ['Cautious and Steady', 'You threw on the gentle side. You would rather come up short than overdo it.'] },
  { name: '気分で変える自由人', emoji: '🔄', test: (m) => m.n >= 3 && m.switches >= (m.n - 1) / 2,
    text: '曲げる向きをよく切り替えました。決まったやり方にしばられず、その場で工夫できる人です。',
    en: ['Free-Spirited Improviser', "You kept switching the curl. You aren't tied to one way and adapt on the spot."] },
  { name: 'じっくり作戦家', emoji: '🧠', test: (m) => m.aim > 3,
    text: '一投ごとに時間をかけて狙いました。全体を見わたして、先の展開まで考える人です。',
    en: ['Patient Tactician', 'You took your time on every throw. You see the whole picture and plan ahead.'] },
  { name: '即断即決タイプ', emoji: '⚡', test: (m) => m.aim < 1,
    text: '迷わずすぐに投げていました。決断が早く、テンポよく物事を進める人です。',
    en: ['Quick Decision-Maker', 'You threw without hesitation. You decide fast and keep things moving.'] },
  { name: 'チームの調整役', emoji: '🤝', test: () => true,
    text: '強さも狙いもちょうどよく、かたよりがありません。まわりに合わせて全体をまとめられる人です。',
    en: ['Team Coordinator', 'Balanced power and aim with no extremes. You fit in and bring everyone together.'] },
];

// 画面の言葉
const T = {
  ja: {
    docTitle: 'カーリング｜CPUと3エンド勝負',
    you: 'あなた', end: (i, n) => `第 ${i} エンド / ${n}`, endOver: (i) => `第 ${i} エンド終了`,
    endPts: (team, pts) => (team === 'me' ? `あなたに ${pts} 点` : team === 'cpu' ? `CPU に ${pts} 点` : '0 点（ブランクエンド）'),
    totalLine: (a, b) => `合計　あなた ${a} - ${b} CPU`,
    endHead: 'このエンドの投げ方でわかる あなたの性格', gameHead: '1 試合全体の投げ方でわかる あなたの性格',
    nextEnd: '次のエンドへ', seeResult: '試合結果を見る',
    win: '🏆 あなたの勝ち！', lose: 'CPU の勝ち', draw: '引き分け', sum: '計',
    record: (r) => `通算　${r.win} 勝 ${r.lose} 敗 ${r.draw} 分`, again: 'もう一試合',
    left: '↺ 左へ曲げる', right: '↻ 右へ曲げる',
    hintAim: '引っぱって離すと投げる（引く長さ＝強さ）。曲がる分だけ反対側をねらおう',
    hintSweeping: '🧹 ゴシゴシ！ よくすべって、曲がりにくくなる',
    hintSweep: '画面をこするとスイープ（遠くまで、まっすぐに）', hintCpu: 'CPU の番です',
    power: (p) => `強さ ${p}%（縦の線がティーまで届く目安）`,
    basis: (m) => `強さ ${Math.round(m.p * 100)}%・狙う時間 ${m.aim.toFixed(1)} 秒・スイープ ${m.sweep.toFixed(1)} 秒・当てた ${Math.round(m.hit * 100)}%・ハウスに残った ${Math.round(m.house * 100)}%（${m.n} 投）`,
    top: (n, t, k) => `これまで ${n} 試合でいちばん多いのは「${t}」（${k} 回）`,
  },
  en: {
    docTitle: 'Curling | 3 ends vs. the CPU',
    you: 'You', end: (i, n) => `End ${i} / ${n}`, endOver: (i) => `End ${i} complete`,
    endPts: (team, pts) => (team === 'me' ? `You score ${pts}` : team === 'cpu' ? `CPU scores ${pts}` : '0 points (blank end)'),
    totalLine: (a, b) => `Total　You ${a} - ${b} CPU`,
    endHead: 'What this end says about you', gameHead: 'What your whole game says about you',
    nextEnd: 'Next end', seeResult: 'See results',
    win: '🏆 You win!', lose: 'CPU wins', draw: 'Draw', sum: 'Total',
    record: (r) => `Record　${r.win} W  ${r.lose} L  ${r.draw} D`, again: 'Play again',
    left: '↺ Curl left', right: '↻ Curl right',
    hintAim: 'Drag back and release to throw (longer drag = more power). Aim to the opposite side of the curl.',
    hintSweeping: '🧹 Sweep! It slides farther and curls less',
    hintSweep: 'Rub the screen to sweep (farther and straighter)', hintCpu: "CPU's turn",
    power: (p) => `Power ${p}% (the red line reaches the tee)`,
    basis: (m) => `Power ${Math.round(m.p * 100)}% · Aim ${m.aim.toFixed(1)}s · Sweep ${m.sweep.toFixed(1)}s · Hits ${Math.round(m.hit * 100)}% · In house ${Math.round(m.house * 100)}% (${m.n} throws)`,
    top: (n, t, k) => `Most common in your ${n} games: "${t}" (${k} times)`,
  },
};
const typeName = (t, lang) => (lang === 'en' ? t.en[0] : t.name);
const typeText = (t, lang) => (lang === 'en' ? t.en[1] : t.text);

function diagnose(throws) {
  const n = throws.length;
  if (!n) return null;
  const avg = (f) => throws.reduce((a, t) => a + f(t), 0) / n;
  let switches = 0;
  for (let i = 1; i < n; i++) if (throws[i].curl !== throws[i - 1].curl) switches++;
  const m = {
    n, switches,
    p: avg((t) => t.p), aim: avg((t) => t.aim), sweep: avg((t) => t.sweep),
    hit: avg((t) => (t.hit ? 1 : 0)), house: avg((t) => (t.house ? 1 : 0)),
    out: avg((t) => (t.out ? 1 : 0)), short: avg((t) => (t.short ? 1 : 0)),
  };
  // 言葉は表示のときに選ぶので、ここでは当てはまったタイプと材料だけ返す
  return { t: TYPES.find((x) => x.test(m)), m };
}

function Diag({ d, head, lang, L, top, rounds }) {
  if (!d) return null;
  return (
    <View style={st.diag}>
      <Text style={st.diagHead}>{head}</Text>
      <Text style={st.diagName}>{d.t.emoji} {typeName(d.t, lang)}</Text>
      <Text style={st.diagText}>{typeText(d.t, lang)}</Text>
      <Text style={st.diagBasis}>{L.basis(d.m)}</Text>
      {top && <Text style={st.diagTop}>{L.top(rounds, `${top.t.emoji} ${typeName(top.t, lang)}`, top.n)}</Text>}
    </View>
  );
}

function Stone({ s, mark }) {
  const top = s.team === 'me' ? '#D63031' : '#F2B705';
  const handle = s.team === 'me' ? '#8E1B1B' : '#9C7400';
  return (
    <G>
      <Circle cx={s.x + 0.25} cy={s.y + 0.3} r={R} fill="rgba(0,0,0,0.18)" />
      <Circle cx={s.x} cy={s.y} r={R} fill="#9298A1" stroke="#5E646B" strokeWidth={0.18} />
      <Circle cx={s.x} cy={s.y} r={R * 0.64} fill={top} />
      <Rect x={s.x - R * 0.45} y={s.y - R * 0.13} width={R * 0.9} height={R * 0.26} rx={0.12} fill={handle} />
      {mark && <Circle cx={s.x} cy={s.y} r={R + 0.55} fill="none" stroke="#16A34A" strokeWidth={0.35} />}
    </G>
  );
}

export default function App() {
  const [lang, setLang] = useLang();
  const L = T[lang];
  useDocTitle(L.docTitle);
  const stones = useRef([]);
  const [endIdx, setEndIdx] = useState(0);
  const [first, setFirst] = useState('me'); // このエンドで先に投げるチーム
  const [turn, setTurn] = useState(0); // このエンドで何投目か（0〜7）
  const [phase, setPhase] = useState('aim'); // aim / moving / cpuWait / endResult / over
  const [endScores, setEndScores] = useState([]); // [{ me, cpu }]
  const [lastEnd, setLastEnd] = useState(null);
  const [curl, setCurl] = useState(1);
  const [aim, setAim] = useState(null);
  const [sweeping, setSweeping] = useState(false);
  const [record, setRecord] = useState({ win: 0, lose: 0, draw: 0 });
  const [, setTick] = useState(0);
  const sweepAt = useRef(0);
  const myThrows = useRef([]); // 自分の投石の記録（性格診断用）
  const endStart = useRef(0); // このエンドの最初の記録が何番目か
  const curRec = useRef(null); // いますべっている自分の投石の記録
  const [gameDiag, setGameDiag] = useState(null);
  const thrower = turn % 2 === 0 ? first : other(first);

  useEffect(() => {
    AsyncStorage.getItem(KEY).then((s) => { if (s) setRecord(JSON.parse(s)); }).catch(() => {});
  }, []);

  const throwStone = (team, vx, vy, c) => {
    const s = { team, x: RX, y: RY, vx, vy, curl: c, thrown: true, hit: false };
    stones.current.push(s);
    setPhase('moving');
    return s;
  };

  // CPU の番
  useEffect(() => {
    if (phase !== 'cpuWait') return;
    const t = setTimeout(() => {
      const p = cpuPlan(stones.current);
      throwStone('cpu', p.vx, p.vy, 0);
    }, 1000);
    return () => clearTimeout(t);
  }, [phase]);

  // 投げたあとの動き
  useEffect(() => {
    if (phase !== 'moving') return;
    let raf;
    let last = null;
    const f = (t) => {
      const dt = last == null ? 1 / 60 : Math.min(0.033, (t - last) / 1000);
      last = t;
      const sw = thrower === 'me' && Date.now() - sweepAt.current < 160;
      setSweeping(sw);
      if (sw && curRec.current) curRec.current.sweep += dt;
      const moving = step(stones.current, dt, sw);
      setTick((x) => x + 1);
      if (moving) { raf = requestAnimationFrame(f); return; }
      // 全部止まった：ホッグラインを越えなかった投石は除外
      stones.current.forEach((s) => { if (s.thrown && !s.hit && s.y - R > HOG) s.short = true; });
      stones.current = stones.current.filter((s) => !s.short);
      const rec = curRec.current;
      if (rec) {
        const s = rec.stone;
        rec.hit = !!s.hit; rec.out = !!s.out; rec.short = !!s.short;
        rec.house = !s.out && !s.short && distH(s) <= HOUSE[0] + R;
        delete rec.stone;
        curRec.current = null;
      }
      stones.current.forEach((s) => { s.thrown = false; s.curl = 0; });
      setSweeping(false);
      const nt = turn + 1;
      if (nt >= PER * 2) {
        const r = scoreEnd(stones.current);
        const row = { me: r.team === 'me' ? r.pts : 0, cpu: r.team === 'cpu' ? r.pts : 0 };
        setEndScores((a) => [...a, row]);
        r.diag = diagnose(myThrows.current.slice(endStart.current));
        setLastEnd(r);
        setPhase('endResult');
        return;
      }
      setTurn(nt);
      const nextTeam = nt % 2 === 0 ? first : other(first);
      setPhase(nextTeam === 'me' ? 'aim' : 'cpuWait');
    };
    raf = requestAnimationFrame(f);
    return () => cancelAnimationFrame(raf);
  }, [phase]);

  const ctl = useRef({});
  ctl.current.canAim = phase === 'aim' && thrower === 'me';
  ctl.current.canSweep = phase === 'moving' && thrower === 'me';
  ctl.current.release = (dx, dy) => {
    const len = Math.hypot(dx, dy);
    const p = Math.min(len, MAXDRAG) / MAXDRAG;
    if (p < 0.05 || dy / len < 0.3) return; // 弱すぎ・前に向いていないときは投げない
    const v = VMIN + (VMAX - VMIN) * p;
    const s = throwStone('me', (-dx / len) * v, (-dy / len) * v, curl);
    const rec = { p, aim: (Date.now() - (ctl.current.t0 || Date.now())) / 1000, curl, sweep: 0, stone: s };
    myThrows.current.push(rec);
    curRec.current = rec;
  };

  const pan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onPanResponderGrant: () => {
        ctl.current.aiming = ctl.current.canAim;
        if (ctl.current.aiming) { ctl.current.t0 = Date.now(); setAim({ dx: 0, dy: 0 }); }
        if (ctl.current.canSweep) sweepAt.current = Date.now();
      },
      onPanResponderMove: (e, g) => {
        if (ctl.current.aiming) setAim({ dx: g.dx, dy: g.dy });
        else if (ctl.current.canSweep) sweepAt.current = Date.now();
      },
      onPanResponderRelease: (e, g) => {
        if (ctl.current.aiming) { ctl.current.aiming = false; setAim(null); ctl.current.release(g.dx, g.dy); }
      },
      onPanResponderTerminate: () => { ctl.current.aiming = false; setAim(null); },
    })
  ).current;

  const totals = endScores.reduce((a, r) => ({ me: a.me + r.me, cpu: a.cpu + r.cpu }), { me: 0, cpu: 0 });

  function nextEnd() {
    if (endIdx + 1 >= ENDS) {
      const res = totals.me > totals.cpu ? 'win' : totals.me < totals.cpu ? 'lose' : 'draw';
      const gd = diagnose(myThrows.current);
      const types = { ...(record.types || {}) };
      if (gd) {
        types[gd.t.name] = (types[gd.t.name] || 0) + 1;
        const top = Object.entries(types).sort((a, b) => b[1] - a[1])[0];
        gd.top = top[1] >= 2 ? { t: TYPES.find((x) => x.name === top[0]), n: top[1] } : null;
      }
      setGameDiag(gd);
      const nr = { ...record, [res]: record[res] + 1, types };
      setRecord(nr);
      AsyncStorage.setItem(KEY, JSON.stringify(nr)).catch(() => {});
      setPhase('over');
      return;
    }
    // 点を取ったチームが次のエンドで先に投げる（点が入らなければそのまま）
    const nf = lastEnd && lastEnd.team ? lastEnd.team : first;
    stones.current = [];
    endStart.current = myThrows.current.length;
    setFirst(nf);
    setTurn(0);
    setEndIdx(endIdx + 1);
    setPhase(nf === 'me' ? 'aim' : 'cpuWait');
  }

  function restart() {
    stones.current = [];
    myThrows.current = [];
    endStart.current = 0;
    curRec.current = null;
    setGameDiag(null);
    setEndScores([]);
    setLastEnd(null);
    setFirst('me');
    setTurn(0);
    setEndIdx(0);
    setPhase('aim');
  }

  // 残りの投石数
  const thrownBy = (team) => {
    let n = 0;
    for (let i = 0; i < turn + (phase === 'moving' || phase === 'endResult' || phase === 'over' ? 1 : 0); i++) {
      if ((i % 2 === 0 ? first : other(first)) === team) n++;
    }
    return n;
  };
  const left = { me: PER - thrownBy('me'), cpu: PER - thrownBy('cpu') };
  const dots = (n) => '●'.repeat(Math.max(0, n)) + '○'.repeat(PER - Math.max(0, n));

  const shot = phase === 'moving' ? null : houseOrder(stones.current)[0];
  let aimInfo = null;
  if (aim) {
    const len = Math.hypot(aim.dx, aim.dy);
    if (len > 2) {
      const p = Math.min(len, MAXDRAG) / MAXDRAG;
      const ux = -aim.dx / len, uy = -aim.dy / len;
      aimInfo = { p, ok: uy < -0.3 && p >= 0.05, x2: RX + ux * (10 + p * 40), y2: RY + uy * (10 + p * 40) };
    }
  }

  let hint = '';
  if (phase === 'aim') hint = L.hintAim;
  else if (phase === 'moving' && thrower === 'me') hint = sweeping ? L.hintSweeping : L.hintSweep;
  else if (phase === 'cpuWait' || phase === 'moving') hint = L.hintCpu;

  return (
    <View style={st.root}>
      <StatusBar style="dark" />
      <LangToggle lang={lang} setLang={setLang} />
      <View style={st.head}>
        <Text style={st.headBig}>
          <Text style={{ color: '#D63031' }}>{L.you} {totals.me}</Text>
          <Text style={{ color: '#555' }}> - </Text>
          <Text style={{ color: '#B98900' }}>{totals.cpu} CPU</Text>
        </Text>
        <Text style={st.headSmall}>
          {L.end(endIdx + 1, ENDS)}　 <Text style={{ color: '#D63031' }}>{dots(left.me)}</Text>　<Text style={{ color: '#B98900' }}>{dots(left.cpu)}</Text>
        </Text>
      </View>

      <View style={{ width: VW, height: VH }} {...pan.panHandlers}>
        <View pointerEvents="none" style={StyleSheet.absoluteFill}>
          <Svg width={VW} height={VH} viewBox={`0 0 ${CW} ${CH}`}>
            <Rect x={0} y={0} width={CW} height={CH} fill="#EEF5FB" />
            <Circle cx={HX} cy={HY} r={HOUSE[0]} fill="#2E6FC4" />
            <Circle cx={HX} cy={HY} r={HOUSE[1]} fill="#FFFFFF" />
            <Circle cx={HX} cy={HY} r={HOUSE[2]} fill="#D6343A" />
            <Circle cx={HX} cy={HY} r={HOUSE[3]} fill="#FFFFFF" />
            <Line x1={HX} y1={2} x2={HX} y2={CH - 2} stroke="#9FB3C8" strokeWidth={0.15} />
            <Line x1={0} y1={HY} x2={CW} y2={HY} stroke="#5D6B7A" strokeWidth={0.18} />
            <Line x1={0} y1={BACK} x2={CW} y2={BACK} stroke="#5D6B7A" strokeWidth={0.3} />
            <Line x1={0} y1={HOG} x2={CW} y2={HOG} stroke="#C0392B" strokeWidth={0.5} />
            <Rect x={RX - 2} y={RY + 3} width={4} height={1.2} rx={0.4} fill="#33414F" />
            {aimInfo && (
              <Line x1={RX} y1={RY} x2={aimInfo.x2} y2={aimInfo.y2} stroke={aimInfo.ok ? '#16A34A' : '#999'} strokeWidth={0.4} strokeDasharray="1.2,0.9" strokeLinecap="round" />
            )}
            {phase === 'aim' && <Stone s={{ team: 'me', x: RX, y: RY }} />}
            {phase === 'cpuWait' && <Stone s={{ team: 'cpu', x: RX, y: RY }} />}
            {stones.current.map((s, i) => <Stone key={i} s={s} mark={shot === s} />)}
            {sweeping && stones.current.filter((s) => s.thrown).map((s, i) => (
              <G key={`sw${i}`}>
                <Line x1={s.x - 2.2} y1={s.y - 3} x2={s.x + 2.2} y2={s.y - 3.4} stroke="#7A4E2D" strokeWidth={0.5} strokeLinecap="round" />
                <Line x1={s.x - 2.2} y1={s.y - 4.2} x2={s.x + 2.2} y2={s.y - 3.8} stroke="#7A4E2D" strokeWidth={0.5} strokeLinecap="round" />
              </G>
            ))}
            <Rect x={0} y={0} width={CW} height={CH} fill="none" stroke="#8EA3B8" strokeWidth={0.5} />
          </Svg>
        </View>

        {phase === 'endResult' && lastEnd && (
          <View style={[st.overlay, st.overlayLow]}>
            <View style={st.card}>
              <Text style={st.cardHead}>{L.endOver(endIdx + 1)}</Text>
              <Text style={[st.cardBig, { color: lastEnd.team === 'me' ? '#D63031' : lastEnd.team === 'cpu' ? '#B98900' : '#333' }]}>
                {L.endPts(lastEnd.team, lastEnd.pts)}
              </Text>
              <Text style={st.cardMid}>{L.totalLine(totals.me, totals.cpu)}</Text>
              <Diag d={lastEnd.diag} head={L.endHead} lang={lang} L={L} />
              <Pressable style={st.btn} onPress={nextEnd}>
                <Text style={st.btnText}>{endIdx + 1 < ENDS ? L.nextEnd : L.seeResult}</Text>
              </Pressable>
            </View>
          </View>
        )}

        {phase === 'over' && (
          <View style={st.overlay}>
            <View style={st.card}>
              <Text style={[st.cardBig, { color: totals.me > totals.cpu ? '#D63031' : '#333' }]}>
                {totals.me > totals.cpu ? L.win : totals.me < totals.cpu ? L.lose : L.draw}
              </Text>
              <View style={st.table}>
                <View style={st.col}><Text style={st.th}> </Text><Text style={[st.td, { color: '#D63031' }]}>{L.you}</Text><Text style={[st.td, { color: '#B98900' }]}>CPU</Text></View>
                {endScores.map((r, i) => (
                  <View key={i} style={st.col}><Text style={st.th}>{i + 1}</Text><Text style={st.td}>{r.me}</Text><Text style={st.td}>{r.cpu}</Text></View>
                ))}
                <View style={st.col}><Text style={st.th}>{L.sum}</Text><Text style={[st.td, st.bold]}>{totals.me}</Text><Text style={[st.td, st.bold]}>{totals.cpu}</Text></View>
              </View>
              <Diag d={gameDiag} head={L.gameHead} lang={lang} L={L} top={gameDiag && gameDiag.top} rounds={record.win + record.lose + record.draw} />
              <Text style={st.cardSmall}>{L.record(record)}</Text>
              <Pressable style={st.btn} onPress={restart}><Text style={st.btnText}>{L.again}</Text></Pressable>
            </View>
          </View>
        )}
      </View>

      {phase === 'aim' && (
        <View style={st.curlRow}>
          <Pressable style={[st.curlBtn, curl === -1 && st.curlOn]} onPress={() => setCurl(-1)}>
            <Text style={[st.curlText, curl === -1 && st.curlTextOn]}>{L.left}</Text>
          </Pressable>
          <Pressable style={[st.curlBtn, curl === 1 && st.curlOn]} onPress={() => setCurl(1)}>
            <Text style={[st.curlText, curl === 1 && st.curlTextOn]}>{L.right}</Text>
          </Pressable>
        </View>
      )}
      {aimInfo && (
        <View style={st.meter}>
          <View style={[st.meterFill, { width: `${aimInfo.p * 100}%` }]} />
          <View style={[st.meterTick, { left: `${P_TEE * 100}%` }]} />
        </View>
      )}
      <Text style={st.hint}>{aimInfo ? L.power(Math.round(aimInfo.p * 100)) : hint}</Text>
    </View>
  );
}

const st = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#DCE7F1', alignItems: 'center', paddingTop: 44, userSelect: 'none' },
  head: { alignItems: 'center', marginBottom: 6 },
  headBig: { fontSize: 22, fontWeight: 'bold' },
  headSmall: { fontSize: 13, color: '#33414F', marginTop: 2 },
  curlRow: { flexDirection: 'row', marginTop: 8 },
  curlBtn: { borderWidth: 1, borderColor: '#8EA3B8', borderRadius: 18, paddingVertical: 7, paddingHorizontal: 14, marginHorizontal: 5, backgroundColor: '#FFF' },
  curlOn: { backgroundColor: '#2E6FC4', borderColor: '#2E6FC4' },
  curlText: { fontSize: 14, color: '#33414F' },
  curlTextOn: { color: '#FFF', fontWeight: 'bold' },
  meter: { width: VW, height: 10, backgroundColor: '#FFF', borderRadius: 5, marginTop: 8, overflow: 'hidden' },
  meterFill: { height: '100%', backgroundColor: '#16A34A' },
  meterTick: { position: 'absolute', top: 0, bottom: 0, width: 2, backgroundColor: '#C0392B' },
  hint: { fontSize: 13, color: '#33414F', marginTop: 8, textAlign: 'center', paddingHorizontal: 16, minHeight: 36 },
  overlay: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.3)', alignItems: 'center', justifyContent: 'center', padding: 10 },
  diag: { marginTop: 10, backgroundColor: '#EEF4FB', borderRadius: 12, padding: 10, alignItems: 'center', alignSelf: 'stretch' },
  diagHead: { fontSize: 11, color: '#5A6B7D' },
  diagName: { fontSize: 18, fontWeight: 'bold', color: '#2E6FC4', marginTop: 3 },
  diagText: { fontSize: 13, color: '#333', lineHeight: 19, marginTop: 4, textAlign: 'center' },
  diagBasis: { fontSize: 10, color: '#5A6B7D', marginTop: 5, textAlign: 'center' },
  diagTop: { fontSize: 11, color: '#333', marginTop: 5, textAlign: 'center' },
  overlayLow: { justifyContent: 'flex-end', paddingBottom: 20, backgroundColor: 'rgba(0,0,0,0.12)' }, // ハウスが見えるように下に出す
  card: { backgroundColor: '#FFF', borderRadius: 16, padding: 18, alignItems: 'center', width: '100%' },
  cardHead: { fontSize: 13, color: '#666' },
  cardBig: { fontSize: 22, fontWeight: 'bold', marginTop: 4, textAlign: 'center' },
  cardMid: { fontSize: 14, color: '#333', marginTop: 6 },
  cardSmall: { fontSize: 12, color: '#666', marginTop: 10 },
  table: { flexDirection: 'row', marginTop: 12, borderWidth: 1, borderColor: '#CBD5E1', borderRadius: 8, overflow: 'hidden' },
  col: { alignItems: 'center', borderRightWidth: 1, borderColor: '#CBD5E1', paddingHorizontal: 6 },
  th: { fontSize: 11, color: '#666', paddingVertical: 2 },
  td: { fontSize: 14, color: '#333', paddingVertical: 2 },
  bold: { fontWeight: 'bold' },
  btn: { marginTop: 14, backgroundColor: '#2E6FC4', borderRadius: 22, paddingVertical: 11, paddingHorizontal: 30 },
  btnText: { color: '#FFF', fontSize: 16, fontWeight: 'bold' },
});
