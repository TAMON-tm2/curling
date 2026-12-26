// カーリング：CPU と 3 エンド対戦。引っぱってまっすぐ投げ、すべっている間は押す位置で曲げる・伸ばす・止める
import React, { useEffect, useRef, useState } from 'react';
import { Animated, Dimensions, Linking, PanResponder, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, G, Line, Polygon, Rect } from 'react-native-svg';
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
const DEC = 8; // ふつうの減速（押していないとき）
const E = 0.9; // ストーン同士の反発
// 投げた後、画面を押している間だけ効く操作。押す位置がハウスの中心から離れるほど強く効く
const PRESS_X_FULL = 12; // 中心から左右にこれだけ離れた所を押すと、曲がりが最大
const PRESS_FAR_FULL = 16; // 中心より先（奥）にこれだけ離れた所を押すと、伸びが最大
const PRESS_NEAR_FULL = 30; // 中心より手前にこれだけ離れた所を押すと、ブレーキが最大
const PRESS_CURL = 3.2; // 曲がりの強さ（最大のときの横向きの加速度。遅いほど曲がりやすい）
const PRESS_GLIDE = 0.45; // 先を押したときに減らす摩擦の割合（最大で 8 → 4.4）
const PRESS_BRAKE = 1.5; // 手前を押したときに増やす摩擦の割合（最大で 8 → 20）
// CPU の強さ（ばらつきを大きくするほど弱くなる）
const CPU_AIM_SPREAD = 0.12; // 投げる向きのばらつき（ラジアン。±この半分）
const CPU_SPEED_SPREAD = 0.16; // 投げる速さのばらつき（割合。±この半分）
const CPU_TARGET_SPREAD = 6; // 中心をねらうときの、ねらう点のばらつき（±この半分）
const CPU_TAKEOUT_SPEED = 34; // 相手のストーンをはじき出すときの速さ
const CPU_GUARD_RATE = 0.4; // 自分が一番のときにガードを置く割合
// 自分が投げた番の石の動きの速さ（CPU の番はいつも 1。1 = もとの速さ。小さいほどゆっくり滑り、投げた後に操作できる時間が長くなる。届く距離・曲がる幅は変わらない）
const SIM_SPEED = 0.6;
// 演出
const HITSTOP_MS = 60; // ぶつかった瞬間に止める時間
const CM_PER_UNIT = 10; // 1 単位 = 10cm（ストーンの半径 1.45 ≒ 実物の 14.5cm）
const SHARE_URL = 'https://tamon-tm2.github.io/curling/';
const VMIN = 14;
const VMAX = 38;
const MAXDRAG = 150; // いちばん強く投げるのに引っぱる長さ（画面の点）
const ENDS = 3;
const PER = 4; // 1 エンドに 1 チームが投げる数
// 障害物（動かない岩）とラッキーアイテム（すり抜ける星）
const OBS_E = 0.8; // 障害物に当たったときの反発
const OBS_R_MIN = 1.6; // ランダムに出る障害物の半径（1.6〜2.0）
const OBS_R_MAX = 2.0;
const OBS_PLACE_R = 1.8; // 置いた障害物の半径
const ITEM_R = 1.5; // 星の半径（石の中心がこれ＋R 以内を通ったら取る）
const TAP_PX = 8; // これより動かさずに離したら「タップ」
const PLACE_NEAR_THROW = 8; // 投げる位置からこれより近くには置けない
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

// 押している位置 → 効き方（curl：-1 左〜+1 右、glide：0〜1 伸びる、brake：0〜1 止まる）
function pressEffect(p) {
  if (!p) return null;
  const dx = p.x - HX, dy = p.y - HY; // dy が - なら中心より先（奥）、+ なら手前
  return {
    curl: Math.max(-1, Math.min(1, dx / PRESS_X_FULL)),
    glide: dy < 0 ? Math.min(1, -dy / PRESS_FAR_FULL) : 0,
    brake: dy > 0 ? Math.min(1, dy / PRESS_NEAR_FULL) : 0,
  };
}
// 押している間の摩擦（減速）。離しているときは DEC のまま
const decOf = (eff) => (eff ? DEC * (1 - PRESS_GLIDE * eff.glide + PRESS_BRAKE * eff.brake) : DEC);

const HITS = []; // ぶつかった場所と強さ（演出用。物理には使わない）

// 置ける場所か（シートの中・投げる位置から離れている・ハウスの中心／石／ほかの障害物／星に重ならない）
function canPlace(x, y, r, stones, obs, item) {
  if (x < r || x > CW - r || y < BACK + r || y > CH - r) return false;
  if (Math.hypot(x - RX, y - RY) < PLACE_NEAR_THROW) return false;
  if (Math.hypot(x - HX, y - HY) < HOUSE[2] + r) return false;
  if (stones.some((s) => Math.hypot(x - s.x, y - s.y) < R + r + 0.3)) return false;
  if (obs.some((o) => Math.hypot(x - o.x, y - o.y) < o.r + r + 0.3)) return false;
  if (item && Math.hypot(x - item.x, y - item.y) < item.r + r) return false;
  return true;
}

// エンドの始めの障害物（1〜2 個）と星（1 個）をランダムに置く
function makeField() {
  const rnd = (a, b) => a + Math.random() * (b - a);
  const obs = [];
  const n = Math.random() < 0.5 ? 1 : 2;
  for (let k = 0; k < 300 && obs.length < n; k++) {
    const r = rnd(OBS_R_MIN, OBS_R_MAX), x = rnd(5, 31), y = rnd(34, 64);
    if (Math.hypot(x - HX, y - HY) < HOUSE[0] + r || Math.hypot(x - RX, y - RY) < 10) continue;
    if (obs.some((o) => Math.hypot(x - o.x, y - o.y) < o.r + r + 2 * R + 1)) continue; // 間を石が通れるくらい離す
    obs.push({ x, y, r });
  }
  let item = null;
  for (let k = 0; k < 300 && !item; k++) {
    const x = rnd(5, 31), y = rnd(36, 66);
    if (Math.hypot(x - RX, y - RY) < 10) continue;
    if (obs.some((o) => Math.hypot(x - o.x, y - o.y) < o.r + ITEM_R + 2 * R)) continue;
    item = { x, y, r: ITEM_R, ph: Math.random() * 6 };
  }
  return { obs, item };
}

// 動かない円（障害物）とストーンの衝突。石どうしの衝突とは別に、毎コマの最後に調べる
function collideObs(stones, obs) {
  for (const o of obs) {
    for (const s of stones) {
      const dx = s.x - o.x, dy = s.y - o.y, d = Math.hypot(dx, dy);
      if (d >= o.r + R || d < 1e-6) continue;
      const nx = dx / d, ny = dy / d;
      s.x = o.x + nx * (o.r + R); s.y = o.y + ny * (o.r + R); // 重なった分だけ外へ戻す
      const vn = s.vx * nx + s.vy * ny;
      if (vn < 0) {
        s.vx -= (1 + OBS_E) * vn * nx; s.vy -= (1 + OBS_E) * vn * ny;
        s.curl = 0; s.bumped = true;
        HITS.push({ x: o.x + nx * o.r, y: o.y + ny * o.r, v: -vn }); // 演出用の記録だけ
      }
    }
  }
}

// 1 コマ進める。eff：押している効き方（投げたばかりのストーンにだけ効く）。field：{ obs, item, canPick(team) }。返り値：まだ動いているか
function step(stones, dt, eff, field) {
  const n = 4;
  const h = dt / n;
  for (let k = 0; k < n; k++) {
    for (const s of stones) {
      const sp = Math.hypot(s.vx, s.vy);
      if (sp <= 0) continue;
      const e = eff && s.thrown ? eff : null;
      if (e && e.curl) {
        const a = PRESS_CURL * (0.4 + 0.6 * (1 - Math.min(1, sp / VMAX)));
        // 進む向きに対して直角、画面の左右（curl が + なら右）へ曲げる
        let px = -s.vy / sp, py = s.vx / sp;
        if (px < 0) { px = -px; py = -py; }
        s.vx += px * e.curl * a * h;
        s.vy += py * e.curl * a * h;
      }
      const sp2 = Math.hypot(s.vx, s.vy);
      const ns = Math.max(0, sp2 - decOf(e) * h);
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
          HITS.push({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, v: rel }); // 演出用の記録だけ
        }
      }
    }
    if (field) {
      collideObs(stones, field.obs);
      // 星は当たり判定なし：動いている石の中心が近くを通ったら、その石のチームが取る（石はそのまま進む）
      const it = field.item;
      if (it && !it.taken) {
        for (const s of stones) {
          if ((s.vx || s.vy) && Math.hypot(s.x - it.x, s.y - it.y) <= it.r + R && field.canPick(s.team)) { it.taken = s.team; break; }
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
// 投げる位置から (tx, ty) までのまっすぐな道に障害物があるか
function blocked(tx, ty, obs) {
  const ax = tx - RX, ay = ty - RY, L2 = ax * ax + ay * ay || 1;
  return obs.some((o) => {
    const t = Math.max(0, Math.min(1, ((o.x - RX) * ax + (o.y - RY) * ay) / L2));
    return Math.hypot(RX + ax * t - o.x, RY + ay * t - o.y) < o.r + R + 0.3;
  });
}

function cpuPlan(stones, obs = []) {
  const h = houseOrder(stones);
  let tx, ty, v;
  if (h.length && h[0].team === 'me') {
    tx = h[0].x; ty = h[0].y; v = CPU_TAKEOUT_SPEED;
  } else if (h.length && h[0].team === 'cpu' && Math.random() < CPU_GUARD_RATE) {
    tx = HX + (Math.random() - 0.5) * 6; ty = HY + 16; // ガードを置く
    v = Math.sqrt(2 * DEC * Math.hypot(tx - RX, ty - RY));
  } else {
    tx = HX + (Math.random() - 0.5) * CPU_TARGET_SPREAD; ty = HY + (Math.random() - 0.5) * CPU_TARGET_SPREAD;
    v = Math.sqrt(2 * DEC * Math.hypot(tx - RX, ty - RY));
  }
  // 障害物にまっすぐ当たる道なら、ねらう点を少し横にずらす
  if (blocked(tx, ty, obs)) {
    const dx = [2, -2, 4, -4, 6, -6].find((d) => !blocked(tx + d, ty, obs));
    if (dx !== undefined) tx += dx;
  }
  const ang = Math.atan2(ty - RY, tx - RX) + (Math.random() - 0.5) * CPU_AIM_SPREAD;
  v *= 1 + (Math.random() - 0.5) * CPU_SPEED_SPREAD;
  return { vx: Math.cos(ang) * v, vy: Math.sin(ang) * v };
}

// 投げ方で性格診断（上から順に当てはまったものになる）
// 各投：p 強さ、aim 狙う秒数、curl 主に押した側（-1 左 / 0 / 1 右）、press 押して操った秒数、hit 他のストーンに当てた、house ハウスに残った、out 奥か横へ出た、short ホッグライン手前
const TYPES = [
  { name: '粘りの操縦士', emoji: '🕹️', test: (m) => m.press >= 3 / SIM_SPEED,
    text: 'すべっている間、ずっと押して石を操り続けました。最後まであきらめずに力を出し切る努力家です。',
    en: ['Never-Give-Up Pilot', 'You kept pressing and steering the whole way. A hard worker who never gives up until the very end.'] },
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
    hintAim: '引っぱって離すと投げる（引く長さ＝強さ）。投げた後、止めたい場所の左右を押して曲げて、先を押すと伸びて、手前を押すと止まる',
    hintSteer: '投げた後、止めたい場所の左右を押して曲げて、先を押すと伸びて、手前を押すと止まる',
    pressing: (parts) => `押している：${parts.join('・')}`,
    pLeft: (n) => `← 左へ曲げる ${n}%`, pRight: (n) => `右へ曲げる → ${n}%`, pGlide: (n) => `伸ばす ${n}%`, pBrake: (n) => `止める ${n}%`,
    hintCpu: 'CPU の番です',
    near: (cm) => `中心まであと${cm}cm`,
    share: '結果をXでシェア',
    shareText: (res, a, b, type) =>
      `${res === 'win' ? `カーリングでCPUに${a}-${b}で勝ち！` : res === 'lose' ? `カーリングでCPUに${a}-${b}で負け…` : `カーリングでCPUと${a}-${b}で引き分け。`}投げ方の性格診断は「${type}」でした\n${SHARE_URL}\n#カーリング #ブラウザゲーム`,
    power: (p) => `強さ ${p}%（縦の線がティーまで届く目安）`,
    basis: (m) => `強さ ${Math.round(m.p * 100)}%・狙う時間 ${m.aim.toFixed(1)} 秒・押した時間 ${m.press.toFixed(1)} 秒・当てた ${Math.round(m.hit * 100)}%・ハウスに残った ${Math.round(m.house * 100)}%（${m.n} 投）`,
    top: (n, t, k) => `これまで ${n} 試合でいちばん多いのは「${t}」（${k} 回）`,
    hintTap: '★ 盤面を軽くタップすると、そこに障害物を置ける。',
    lucky: (team) => (team === 'me' ? 'ラッキー！' : 'CPU がラッキー！'),
    hold: (team) => `★ ${team === 'me' ? 'あなた' : 'CPU'}：障害物 1`,
    cantPlace: 'ここには置けません',
    cpuPlaced: 'CPU が障害物を置いた',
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
    hintAim: 'Drag back and release to throw (longer drag = more power). After throwing, press left or right of where you want it to stop to curl it, beyond that spot to make it slide farther, and in front of it to stop it.',
    hintSteer: 'After throwing, press left or right of where you want it to stop to curl it, beyond that spot to make it slide farther, and in front of it to stop it.',
    pressing: (parts) => `Pressing: ${parts.join(' · ')}`,
    pLeft: (n) => `← Curl left ${n}%`, pRight: (n) => `Curl right → ${n}%`, pGlide: (n) => `Slide farther ${n}%`, pBrake: (n) => `Brake ${n}%`,
    hintCpu: "CPU's turn",
    near: (cm) => `${cm} cm from the center`,
    share: 'Share on X',
    shareText: (res, a, b, type) =>
      `${res === 'win' ? `I beat the CPU ${a}-${b} at Curling!` : res === 'lose' ? `I lost to the CPU ${a}-${b} at Curling.` : `I tied the CPU ${a}-${b} at Curling.`} My throwing style: "${type}"\n${SHARE_URL}\n#カーリング #ブラウザゲーム`,
    power: (p) => `Power ${p}% (the red line reaches the tee)`,
    basis: (m) => `Power ${Math.round(m.p * 100)}% · Aim ${m.aim.toFixed(1)}s · Pressed ${m.press.toFixed(1)}s · Hits ${Math.round(m.hit * 100)}% · In house ${Math.round(m.house * 100)}% (${m.n} throws)`,
    top: (n, t, k) => `Most common in your ${n} games: "${t}" (${k} times)`,
    hintTap: '★ Tap the sheet to place an obstacle there. ',
    lucky: (team) => (team === 'me' ? 'Lucky!' : 'CPU got lucky!'),
    hold: (team) => `★ ${team === 'me' ? 'You' : 'CPU'}: 1 obstacle`,
    cantPlace: "Can't place it here",
    cpuPlaced: 'CPU placed an obstacle',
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
    p: avg((t) => t.p), aim: avg((t) => t.aim), press: avg((t) => t.press),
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

// 出てくるときにポンと弾む
function Pop({ children, style }) {
  const a = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.spring(a, { toValue: 1, friction: 5, tension: 160, useNativeDriver: false }).start();
  }, []);
  const scale = a.interpolate({ inputRange: [0, 1], outputRange: [0.55, 1] });
  const opacity = a.interpolate({ inputRange: [0, 0.4], outputRange: [0, 1], extrapolate: 'clamp' });
  return <Animated.View style={[style, { opacity, transform: [{ scale }] }]}>{children}</Animated.View>;
}

// X の文字数の数え方：URL は 23 字、日本語などの全角は 2 字
function xLength(text) {
  let n = 0;
  for (const part of text.split(/(https?:\/\/\S+)/)) {
    if (/^https?:\/\//.test(part)) { n += 23; continue; }
    for (const ch of part) {
      const c = ch.codePointAt(0);
      n += c <= 0x10ff || (c >= 0x2000 && c <= 0x200d) || (c >= 0x2010 && c <= 0x201f) || (c >= 0x2032 && c <= 0x2037) ? 1 : 2;
    }
  }
  return n;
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

// 動かない灰色の岩
function Rock({ o }) {
  return (
    <G>
      <Circle cx={o.x + 0.3} cy={o.y + 0.35} r={o.r} fill="rgba(0,0,0,0.2)" />
      <Circle cx={o.x} cy={o.y} r={o.r} fill="#7E858D" stroke="#4E545B" strokeWidth={0.22} />
      <Circle cx={o.x - o.r * 0.3} cy={o.y - o.r * 0.32} r={o.r * 0.38} fill="#A3A9B0" />
      <Circle cx={o.x + o.r * 0.35} cy={o.y + o.r * 0.3} r={o.r * 0.18} fill="#666C73" />
    </G>
  );
}

// 半透明でゆっくり脈打つ星（当たり判定なし）
function Star({ it, now }) {
  const k = 0.5 + 0.5 * Math.sin(now / 420 + it.ph);
  const ro = it.r * (1 + 0.12 * k), ri = ro * 0.45;
  const pts = [];
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5, rr = i % 2 ? ri : ro;
    pts.push(`${(it.x + Math.cos(a) * rr).toFixed(3)},${(it.y + Math.sin(a) * rr).toFixed(3)}`);
  }
  return (
    <G opacity={0.4 + 0.1 * k}>
      <Circle cx={it.x} cy={it.y} r={ro * 1.15} fill="#FFE98A" opacity={0.5} />
      <Polygon points={pts.join(' ')} fill="#FFC21A" stroke="#D19A00" strokeWidth={0.15} />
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
  const [aim, setAim] = useState(null);
  const [record, setRecord] = useState({ win: 0, lose: 0, draw: 0 });
  const [, setTick] = useState(0);
  const press = useRef(null); // いま押している位置（シートの座標）。押していなければ null
  const sheet = useRef(null);
  const myThrows = useRef([]); // 自分の投石の記録（性格診断用）
  const endStart = useRef(0); // このエンドの最初の記録が何番目か
  const curRec = useRef(null); // いますべっている自分の投石の記録
  const lastStone = useRef(null); // 最後に投げたストーン（止まったら中心までの距離を出す）
  const prevShot = useRef(null); // 前の投石が止まったときの No.1 ストーン
  const fx = useRef({ stopUntil: 0, shake: null, parts: [], glow: null }); // 演出
  const [near, setNear] = useState(null); // { team, cm, x, y }
  const [gameDiag, setGameDiag] = useState(null);
  const field = useRef(null); // { obs: [{ x, y, r }], item: { x, y, r, ph } | null }
  if (!field.current) field.current = makeField();
  const heldRef = useRef({ me: false, cpu: false }); // ラッキーアイテムを持っているか（1 つまで。次のエンドに持ち越す）
  const [held, setHeldState] = useState(heldRef.current);
  const setHold = (team, v) => { heldRef.current = { ...heldRef.current, [team]: v }; setHeldState(heldRef.current); };
  const [toast, setToast] = useState(null); // { key, n } 短い知らせ
  const [lucky, setLucky] = useState(null); // { team, x, y, n } 「ラッキー！」のポップ
  const showToast = (key) => setToast({ key, n: Date.now() });
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(null), 1500); return () => clearTimeout(t); }, [toast]);
  useEffect(() => { if (!lucky) return; const t = setTimeout(() => setLucky(null), 1300); return () => clearTimeout(t); }, [lucky]);
  const thrower = turn % 2 === 0 ? first : other(first);

  useEffect(() => {
    AsyncStorage.getItem(KEY).then((s) => { if (s) setRecord(JSON.parse(s)); }).catch(() => {});
  }, []);

  // 演出（氷の粒・揺れ・光）を動かす
  useEffect(() => {
    let raf;
    let last = null;
    let lastPulse = 0;
    const f = (t) => {
      const dt = last == null ? 1 / 60 : Math.min(0.05, (t - last) / 1000);
      last = t;
      const F = fx.current;
      let active = false;
      if (F.parts.length) {
        for (const p of F.parts) { p.x += p.vx * dt; p.y += p.vy * dt; p.vx *= 1 - 3 * dt; p.vy *= 1 - 3 * dt; p.life -= dt; }
        F.parts = F.parts.filter((p) => p.life > 0);
        active = true;
      }
      const now = performance.now();
      if (F.shake && now - F.shake.t0 > 260) F.shake = null;
      if (F.glow && now - F.glow.t0 > 1100) F.glow = null;
      if (F.lucky && now - F.lucky.t0 > 900) F.lucky = null;
      if (F.shake || F.glow || F.lucky || press.current) active = true;
      // 星が出ている間は、脈打たせるためにときどき描き直す
      if (active || (field.current.item && t - lastPulse > 50)) { lastPulse = t; setTick((x) => x + 1); }
      raf = requestAnimationFrame(f);
    };
    raf = requestAnimationFrame(f);
    return () => cancelAnimationFrame(raf);
  }, []);

  const spray = (x, y, n, speed, color) => {
    const F = fx.current;
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, v = speed * (0.4 + Math.random() * 0.8);
      const life = 0.35 + Math.random() * 0.35;
      F.parts.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life, max: life, r: 0.22 + Math.random() * 0.3, color });
    }
    if (F.parts.length > 120) F.parts.splice(0, F.parts.length - 120);
  };

  const throwStone = (team, vx, vy) => {
    const s = { team, x: RX, y: RY, vx, vy, curl: 0, thrown: true, hit: false };
    stones.current.push(s);
    lastStone.current = s;
    setNear(null);
    setPhase('moving');
    return s;
  };

  // CPU の番
  useEffect(() => {
    if (phase !== 'cpuWait') return;
    let delay = 1000;
    // ラッキーアイテムを持っていたら、ハウスの手前に障害物を置いて守る
    if (heldRef.current.cpu) {
      const fl = field.current;
      for (let k = 0; k < 30; k++) {
        const x = HX + (Math.random() - 0.5) * 6, y = HY + 13 + Math.random() * 3;
        if (!canPlace(x, y, OBS_PLACE_R, stones.current, fl.obs, fl.item)) continue;
        fl.obs.push({ x, y, r: OBS_PLACE_R, placed: 'cpu' });
        setHold('cpu', false);
        spray(x, y, 12, 6, '#B9BEC4');
        showToast('cpuPlaced');
        delay = 1600;
        break;
      }
    }
    const t = setTimeout(() => {
      const p = cpuPlan(stones.current, field.current.obs);
      throwStone('cpu', p.vx, p.vy);
    }, delay);
    return () => clearTimeout(t);
  }, [phase]);

  // 投げたあとの動き
  useEffect(() => {
    if (phase !== 'moving') return;
    let raf;
    let last = null;
    const f = (t) => {
      const dt = (last == null ? 1 / 60 : Math.min(0.033, (t - last) / 1000)) * (thrower === 'me' ? SIM_SPEED : 1);   // 自分の番だけゆっくり滑らせる（CPU の番はもとの速さ）
      last = t;
      const now = performance.now();
      const F = fx.current;
      if (now < F.stopUntil) { setTick((x) => x + 1); raf = requestAnimationFrame(f); return; } // ヒットストップ
      const eff = thrower === 'me' ? pressEffect(press.current) : null;
      const rec = curRec.current;
      if (eff && rec) { rec.press += dt / SIM_SPEED; rec.side += eff.curl * dt; }   // 押した時間は実際の秒数で記録
      HITS.length = 0;
      const fl = field.current;
      const moving = step(stones.current, dt, eff, { obs: fl.obs, item: fl.item, canPick: (team) => !heldRef.current[team] });
      // 星を取った：光と「ラッキー！」を出して、星は消える
      if (fl.item && fl.item.taken) {
        const it = fl.item;
        setHold(it.taken, true);
        F.lucky = { x: it.x, y: it.y, t0: now };
        spray(it.x, it.y, 16, 9, '#FFD23F');
        setLucky({ team: it.taken, x: it.x, y: it.y, n: now });
        fl.item = null;
      }
      // 押している間は、投げたストーンのうしろに氷の粒が舞う
      if (eff) {
        for (const s of stones.current) {
          if (s.thrown && (s.vx || s.vy) && Math.random() < 0.5) {
            spray(s.x, s.y + R * 0.9, 1, 3, eff.brake > 0.05 ? '#F3B7B9' : eff.glide > 0.05 ? '#A9CBEA' : '#BFE3CB');
          }
        }
      }
      const big = HITS.filter((h) => h.v > 1);
      if (big.length) {
        const hv = Math.max(...big.map((h) => h.v));
        F.stopUntil = now + HITSTOP_MS;
        F.shake = { t0: now + HITSTOP_MS, amp: Math.min(5, 1.5 + hv * 0.15) };
        for (const h of big) spray(h.x, h.y, 14, 8 + hv * 0.4, '#A9CBEA');
      }
      setTick((x) => x + 1);
      if (moving) { raf = requestAnimationFrame(f); return; }
      // 全部止まった：ホッグラインを越えなかった投石は除外
      stones.current.forEach((s) => { if (s.thrown && !s.hit && s.y - R > HOG) s.short = true; });
      stones.current = stones.current.filter((s) => !s.short);
      if (rec) {
        const s = rec.stone;
        rec.hit = !!s.hit; rec.out = !!s.out; rec.short = !!s.short;
        rec.house = !s.out && !s.short && distH(s) <= HOUSE[0] + R;
        rec.curl = rec.side < -0.2 ? -1 : rec.side > 0.2 ? 1 : 0;
        delete rec.stone;
        curRec.current = null;
      }
      // 止まったストーンの中心までの距離
      const ls = lastStone.current;
      if (ls && stones.current.includes(ls)) setNear({ team: ls.team, cm: Math.round(distH(ls) * CM_PER_UNIT), x: ls.x, y: ls.y });
      // No.1 ストーンが入れ替わったら光らせる
      const shotNow = houseOrder(stones.current)[0] || null;
      if (shotNow && shotNow !== prevShot.current) F.glow = { s: shotNow, t0: performance.now() };
      prevShot.current = shotNow;
      stones.current.forEach((s) => { s.thrown = false; s.curl = 0; });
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

  // 止まったら押しているのは終わり
  useEffect(() => { if (phase !== 'moving') press.current = null; }, [phase]);

  const ctl = useRef({});
  ctl.current.canAim = phase === 'aim' && thrower === 'me';
  ctl.current.canSteer = phase === 'moving' && thrower === 'me';
  ctl.current.release = (dx, dy) => {
    const len = Math.hypot(dx, dy);
    const p = Math.min(len, MAXDRAG) / MAXDRAG;
    if (p < 0.05 || dy / len < 0.3) return; // 弱すぎ・前に向いていないときは投げない
    const v = VMIN + (VMAX - VMIN) * p;
    const s = throwStone('me', (-dx / len) * v, (-dy / len) * v);
    const rec = { p, aim: (Date.now() - (ctl.current.t0 || Date.now())) / 1000, curl: 0, side: 0, press: 0, stone: s };
    myThrows.current.push(rec);
    curRec.current = rec;
  };
  // 押した点 → シートの座標（マウスでもタッチでも同じ）
  ctl.current.toSheet = (e) => {
    const n = e.nativeEvent;
    let lx = n.locationX, ly = n.locationY;
    const el = sheet.current;
    if (Platform.OS === 'web' && el && el.getBoundingClientRect) {
      const r = el.getBoundingClientRect();
      lx = n.pageX - r.left - (window.scrollX || 0);
      ly = n.pageY - r.top - (window.scrollY || 0);
    }
    return { x: (lx / VW) * CW, y: (ly / VH) * CH };
  };
  ctl.current.pressAt = (e) => { press.current = ctl.current.toSheet(e); };
  // アイテムを持っているときの軽いタップ：その場所に障害物を置く
  ctl.current.place = (p) => {
    const fl = field.current;
    if (!p || !canPlace(p.x, p.y, OBS_PLACE_R, stones.current, fl.obs, fl.item)) { showToast('cantPlace'); return; }
    fl.obs.push({ x: p.x, y: p.y, r: OBS_PLACE_R, placed: 'me' });
    setHold('me', false);
    spray(p.x, p.y, 12, 6, '#B9BEC4');
  };

  const pan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (e) => {
        ctl.current.aiming = ctl.current.canAim;
        if (ctl.current.aiming) { ctl.current.t0 = Date.now(); ctl.current.downAt = ctl.current.toSheet(e); setAim({ dx: 0, dy: 0 }); }
        else if (ctl.current.canSteer) ctl.current.pressAt(e);
      },
      onPanResponderMove: (e, g) => {
        if (ctl.current.aiming) setAim({ dx: g.dx, dy: g.dy });
        else if (ctl.current.canSteer) ctl.current.pressAt(e);
      },
      onPanResponderRelease: (e, g) => {
        press.current = null;
        if (ctl.current.aiming) {
          ctl.current.aiming = false; setAim(null);
          if (heldRef.current.me && Math.hypot(g.dx, g.dy) < TAP_PX) ctl.current.place(ctl.current.downAt);
          else ctl.current.release(g.dx, g.dy);
        }
      },
      onPanResponderTerminate: () => { press.current = null; ctl.current.aiming = false; setAim(null); },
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
        // 前の版のタイプ名（もう無いもの）は数えない
        const top = Object.entries(types).filter(([k]) => TYPES.some((x) => x.name === k)).sort((a, b) => b[1] - a[1])[0];
        gd.top = top && top[1] >= 2 ? { t: TYPES.find((x) => x.name === top[0]), n: top[1] } : null;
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
    field.current = makeField(); // 前のエンドの障害物・星は消して、新しく置く（持っているアイテムは持ち越し）
    prevShot.current = null;
    lastStone.current = null;
    setNear(null);
    endStart.current = myThrows.current.length;
    setFirst(nf);
    setTurn(0);
    setEndIdx(endIdx + 1);
    setPhase(nf === 'me' ? 'aim' : 'cpuWait');
  }

  function restart() {
    stones.current = [];
    field.current = makeField();
    heldRef.current = { me: false, cpu: false };
    setHeldState(heldRef.current);
    myThrows.current = [];
    endStart.current = 0;
    curRec.current = null;
    prevShot.current = null;
    lastStone.current = null;
    setNear(null);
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

  // 押している所の目印と、いま効いていること
  const pr = phase === 'moving' && thrower === 'me' ? press.current : null;
  const eff = pressEffect(pr);
  let hint = '';
  if (phase === 'aim') hint = held.me ? L.hintTap + L.hintAim : L.hintAim;
  else if (phase === 'moving' && thrower === 'me') {
    if (eff) {
      const parts = [];
      const pc = (v) => Math.round(Math.abs(v) * 100);
      if (pc(eff.curl) >= 5) parts.push(eff.curl < 0 ? L.pLeft(pc(eff.curl)) : L.pRight(pc(eff.curl)));
      if (pc(eff.glide) >= 5) parts.push(L.pGlide(pc(eff.glide)));
      if (pc(eff.brake) >= 5) parts.push(L.pBrake(pc(eff.brake)));
      hint = parts.length ? L.pressing(parts) : L.hintSteer;
    } else hint = L.hintSteer;
  } else if (phase === 'cpuWait' || phase === 'moving') hint = L.hintCpu;

  const now = performance.now();
  const F = fx.current;
  let shakeX = 0, shakeY = 0;
  if (F.shake && now >= F.shake.t0) {
    const k = 1 - (now - F.shake.t0) / 260;
    shakeX = Math.sin(now / 17) * F.shake.amp * k;
    shakeY = Math.cos(now / 23) * F.shake.amp * k * 0.6;
  }
  const glow = F.glow ? { s: F.glow.s, k: Math.min(1, (now - F.glow.t0) / 1100) } : null;
  const pulse = 0.5 + 0.5 * Math.sin(now / 120);
  const markColor = eff ? (eff.brake > 0.05 ? '#D6343A' : eff.glide > 0.05 ? '#2E6FC4' : '#16A34A') : '#16A34A';

  // シェア
  let shareUrl = null, shareText = '';
  if (phase === 'over') {
    const res = totals.me > totals.cpu ? 'win' : totals.me < totals.cpu ? 'lose' : 'draw';
    shareText = L.shareText(res, totals.me, totals.cpu, gameDiag ? typeName(gameDiag.t, lang) : '-');
    if (xLength(shareText) > 280) shareText = `${SHARE_URL}\n#カーリング #ブラウザゲーム`; // 念のため（ふつうは 100 字ほど）
    shareUrl = `https://twitter.com/intent/tweet?text=${encodeURIComponent(shareText)}`;
  }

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

      <View ref={sheet} style={{ width: VW, height: VH }} {...(phase === 'over' ? {} : pan.panHandlers)}>
        <View pointerEvents="none" style={[StyleSheet.absoluteFill, { transform: [{ translateX: shakeX }, { translateY: shakeY }] }]}>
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
            {field.current.obs.map((o, i) => <Rock key={`o${i}`} o={o} />)}
            {field.current.item && <Star it={field.current.item} now={now} />}
            {F.lucky && (
              <Circle cx={F.lucky.x} cy={F.lucky.y} r={ITEM_R + ((now - F.lucky.t0) / 900) * 5} fill="none" stroke="#FFD23F" strokeWidth={0.6} opacity={Math.max(0, 1 - (now - F.lucky.t0) / 900)} />
            )}
            {phase === 'aim' && <Stone s={{ team: 'me', x: RX, y: RY }} />}
            {phase === 'cpuWait' && <Stone s={{ team: 'cpu', x: RX, y: RY }} />}
            {glow && (
              <G>
                <Circle cx={glow.s.x} cy={glow.s.y} r={R + 0.6 + glow.k * 4} fill="none" stroke="#FFD23F" strokeWidth={0.7 * (1 - glow.k) + 0.05} opacity={1 - glow.k} />
                <Circle cx={glow.s.x} cy={glow.s.y} r={R + 1.6} fill="#FFE98A" opacity={0.55 * (1 - glow.k)} />
              </G>
            )}
            {stones.current.map((s, i) => <Stone key={i} s={s} mark={shot === s} />)}
            {F.parts.map((p, i) => (
              <Circle key={`p${i}`} cx={p.x} cy={p.y} r={p.r} fill={p.color} stroke="#FFFFFF" strokeWidth={0.06} opacity={Math.max(0, p.life / p.max)} />
            ))}
            {pr && (
              <G>
                <Line x1={HX} y1={HY} x2={pr.x} y2={pr.y} stroke={markColor} strokeWidth={0.15} strokeDasharray="0.6,0.6" opacity={0.6} />
                <Circle cx={pr.x} cy={pr.y} r={2.6 + pulse * 0.8} fill={markColor} opacity={0.18} />
                <Circle cx={pr.x} cy={pr.y} r={1.8} fill="none" stroke={markColor} strokeWidth={0.35} />
                <Circle cx={pr.x} cy={pr.y} r={0.5} fill={markColor} />
                {Math.abs(eff.curl) >= 0.05 && (
                  <Line x1={pr.x} y1={pr.y} x2={pr.x + eff.curl * 5} y2={pr.y} stroke={markColor} strokeWidth={0.45} strokeLinecap="round" />
                )}
              </G>
            )}
            <Rect x={0} y={0} width={CW} height={CH} fill="none" stroke="#8EA3B8" strokeWidth={0.5} />
          </Svg>
        </View>

        {near && phase !== 'endResult' && phase !== 'over' && (
          <View pointerEvents="none" style={[st.near, { left: Math.max(0, Math.min(VW - 170, (near.x / CW) * VW - 85)), top: Math.max(4, (near.y / CH) * VH - 34) }]}>
            <Pop key={`${near.x},${near.y}`} style={[st.nearPill, { borderColor: near.team === 'me' ? '#D63031' : '#B98900' }]}>
              <Text numberOfLines={1} style={[st.nearText, { color: near.team === 'me' ? '#D63031' : '#9C7400' }]}>{L.near(near.cm)}</Text>
            </Pop>
          </View>
        )}

        {(held.me || held.cpu) && phase !== 'over' && (
          <View pointerEvents="none" style={st.holdBox}>
            {['me', 'cpu'].filter((t) => held[t]).map((t) => (
              <Text key={t} numberOfLines={1} style={[st.holdPill, { color: t === 'me' ? '#D63031' : '#9C7400', borderColor: t === 'me' ? '#D63031' : '#B98900' }]}>{L.hold(t)}</Text>
            ))}
          </View>
        )}

        {lucky && (
          <View pointerEvents="none" style={[st.near, { left: Math.max(0, Math.min(VW - 170, (lucky.x / CW) * VW - 85)), top: Math.max(4, (lucky.y / CH) * VH - 40) }]}>
            <Pop key={lucky.n} style={[st.nearPill, st.luckyPill]}>
              <Text numberOfLines={1} style={[st.nearText, st.luckyText]}>{L.lucky(lucky.team)}</Text>
            </Pop>
          </View>
        )}

        {toast && (
          <View pointerEvents="none" style={st.toastBox}>
            <Pop key={toast.n} style={st.toast}>
              <Text numberOfLines={1} style={st.toastText}>{L[toast.key]}</Text>
            </Pop>
          </View>
        )}

        {phase === 'endResult' && lastEnd && (
          <View style={[st.overlay, st.overlayLow]}>
            <Pop style={st.card}>
              <Text style={st.cardHead}>{L.endOver(endIdx + 1)}</Text>
              <Text style={[st.cardBig, { color: lastEnd.team === 'me' ? '#D63031' : lastEnd.team === 'cpu' ? '#B98900' : '#333' }]}>
                {L.endPts(lastEnd.team, lastEnd.pts)}
              </Text>
              <Text style={st.cardMid}>{L.totalLine(totals.me, totals.cpu)}</Text>
              <Diag d={lastEnd.diag} head={L.endHead} lang={lang} L={L} />
              <Pressable style={st.btn} onPress={nextEnd}>
                <Text style={st.btnText}>{endIdx + 1 < ENDS ? L.nextEnd : L.seeResult}</Text>
              </Pressable>
            </Pop>
          </View>
        )}

        {phase === 'over' && (
          <ScrollView style={st.overlayScroll} contentContainerStyle={st.overlayScrollIn}>
            <Pop style={st.card}>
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
              {shareUrl && (
                <Text
                  style={[st.btn, st.btnText, st.shareBtn]}
                  href={shareUrl}
                  hrefAttrs={{ target: '_blank', rel: 'noopener noreferrer' }}
                  onPress={Platform.OS === 'web' ? undefined : () => Linking.openURL(shareUrl)}
                >
                  {L.share}
                </Text>
              )}
            </Pop>
          </ScrollView>
        )}
      </View>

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
  near: { position: 'absolute', width: 170, alignItems: 'center' },
  nearPill: { backgroundColor: 'rgba(255,255,255,0.92)', borderWidth: 1.5, borderRadius: 12, paddingVertical: 3, paddingHorizontal: 8 },
  nearText: { fontSize: 12, fontWeight: 'bold' },
  luckyPill: { borderColor: '#E0A800', backgroundColor: 'rgba(255,248,214,0.95)' },
  luckyText: { color: '#9C6B00', fontSize: 14 },
  holdBox: { position: 'absolute', left: 4, top: 4, alignItems: 'flex-start' },
  holdPill: { fontSize: 11, fontWeight: 'bold', backgroundColor: 'rgba(255,255,255,0.88)', borderWidth: 1, borderRadius: 10, paddingVertical: 1, paddingHorizontal: 6, marginBottom: 3, overflow: 'hidden' },
  toastBox: { position: 'absolute', left: 0, right: 0, top: '77%', alignItems: 'center' },
  toast: { backgroundColor: 'rgba(30,40,50,0.85)', borderRadius: 12, paddingVertical: 5, paddingHorizontal: 12 },
  toastText: { color: '#FFF', fontSize: 13, fontWeight: 'bold' },
  shareBtn: { marginTop: 10, backgroundColor: '#111', paddingVertical: 9, paddingHorizontal: 16, fontSize: 15, textAlign: 'center', textDecorationLine: 'none' },
  overlayScroll: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.3)' }, // 結果が長いときは中でスクロール
  overlayScrollIn: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', padding: 10 },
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
