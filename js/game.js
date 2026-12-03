/* 坦克大战 Tank Battle —— 核心游戏逻辑
 * 纯 Canvas 2D，无外部资源。经典 Battle City 玩法复刻。
 */
(function () {
  'use strict';

  /* ================= 常量 ================= */
  const CELL = 24;          // 小格边长(px)
  const COLS = 26, ROWS = 26;
  const W = CELL * COLS, H = CELL * ROWS; // 624
  const TANK = 48;          // 坦克边长 = 2 小格
  const STEP = 1 / 60;

  const T_EMPTY = 0, T_BRICK = 1, T_STEEL = 2, T_WATER = 3, T_TREE = 4;

  const DIR = [
    { x: 0, y: -1 }, // 0 上
    { x: 1, y: 0 },  // 1 右
    { x: 0, y: 1 },  // 2 下
    { x: -1, y: 0 }  // 3 左
  ];

  const ENEMY_SCORE = { b: 100, f: 200, p: 300, a: 400 };
  const ENEMY_HP = { b: 1, f: 1, p: 1, a: 4 };
  const ENEMY_SPEED = { b: 62, f: 105, p: 72, a: 58 };
  const ENEMY_COLOR = { b: '#c8c8d0', f: '#7ec8e3', p: '#e39a7e', a: '#9dd67e' };

  const POWERUP_KINDS = ['star', 'life', 'bomb', 'shovel', 'clock', 'shield'];

  /* ================= 画布 ================= */
  const canvas = document.getElementById('game');
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;

  /* ================= 游戏状态 ================= */
  let state = 'title';       // title | playing | paused | levelclear | gameover | victory
  let tiles = new Uint8Array(COLS * ROWS);
  let levelIndex = 0;
  let score = 0, lives = 3, hiscore = 0;
  let enemiesQueue = [];     // 本关剩余敌人类型
  let enemiesSpawned = 0;    // 已生成数量（含场上）
  let carriers = new Set();  // 道具车序号
  let maxActive = 4;
  let baseAlive = true;
  let baseFlash = 0;
  let freezeTimer = 0;       // 时钟道具：敌人冻结
  let shovelTimer = 0;       // 铁锹道具：基地钢墙
  let shovelCells = [];      // 被铁锹改写的格子 [{c,r,orig}]
  let levelTimer = 0;
  let stateTimer = 0;
  let time = 0;              // 全局时间（动画用）

  const player = {
    x: 8 * CELL, y: 24 * CELL, dir: 0, speed: 105,
    tier: 1, shield: 0, cooldown: 0, moving: false, tread: 0,
    respawn: 0, alive: true
  };
  let enemies = [];
  let bullets = [];
  let particles = [];
  let powerups = [];
  let spawnAnims = [];       // 出生保护动画

  const keys = {};
  let muted = false;

  try { hiscore = parseInt(localStorage.getItem('tankbattle.hiscore') || '0', 10) || 0; } catch (e) { hiscore = 0; }

  /* ================= 地图 ================= */
  function idx(c, r) { return r * COLS + c; }

  function buildLevel(n) {
    const lv = LEVELS[n];
    tiles.fill(T_EMPTY);
    for (let r = 0; r < 13; r++) {
      for (let c = 0; c < 13; c++) {
        const ch = lv.map[r][c];
        let t = T_EMPTY;
        if (ch === '#') t = T_BRICK;
        else if (ch === '@') t = T_STEEL;
        else if (ch === '~') t = T_WATER;
        else if (ch === '%') t = T_TREE;
        for (let dr = 0; dr < 2; dr++)
          for (let dc = 0; dc < 2; dc++)
            tiles[idx(c * 2 + dc, r * 2 + dr)] = t;
      }
    }
    enemiesQueue = lv.enemies.split('');
    carriers = new Set(lv.carriers);
    maxActive = lv.maxActive;
    enemiesSpawned = 0;
    baseAlive = true;
    freezeTimer = 0;
    levelTimer = 0;
    restoreShovel();
    shovelTimer = 0;
  }

  /* 基地周边铁环（铁锹道具用） */
  const BASE_RING = [
    [11, 23], [12, 23], [13, 23], [14, 23],
    [11, 24], [14, 24], [11, 25], [14, 25]
  ];
  function applyShovel() {
    restoreShovel();
    shovelCells = BASE_RING.map(([c, r]) => {
      const i = idx(c, r);
      const orig = tiles[i];
      tiles[i] = T_STEEL;
      return { c, r, orig };
    });
  }
  function restoreShovel() {
    for (const s of shovelCells) tiles[idx(s.c, s.r)] = s.orig;
    shovelCells = [];
  }

  function isBaseCell(c, r) {
    return r >= 24 && c >= 12 && c <= 13;
  }

  /* ================= 碰撞 ================= */
  function tankSolidCell(c, r) {
    if (c < 0 || r < 0 || c >= COLS || r >= ROWS) return true;
    const t = tiles[idx(c, r)];
    if (t === T_BRICK || t === T_STEEL || t === T_WATER) return true;
    if (isBaseCell(c, r) && baseAlive) return true;
    return false;
  }

  function tankBlocked(x, y, self) {
    // 边界
    if (x < 0 || y < 0 || x + TANK > W || y + TANK > H) return true;
    // 地形
    const c0 = Math.floor(x / CELL), c1 = Math.floor((x + TANK - 1) / CELL);
    const r0 = Math.floor(y / CELL), r1 = Math.floor((y + TANK - 1) / CELL);
    for (let r = r0; r <= r1; r++)
      for (let c = c0; c <= c1; c++)
        if (tankSolidCell(c, r)) return true;
    // 其它坦克（含出生动画中的，防止堆叠卡死）
    const all = self === player ? enemies : [player, ...enemies];
    for (const t of all) {
      if (t === self) continue;
      if (x < t.x + TANK && x + TANK > t.x && y < t.y + TANK && y + TANK > t.y) return true;
    }
    return false;
  }

  /* ================= 实体生成 ================= */
  const PLAYER_SPAWN = { x: 8 * CELL, y: 24 * CELL };
  const ENEMY_SPAWNS = [
    { x: 0, y: 0 }, { x: 12 * CELL, y: 0 }, { x: 24 * CELL, y: 0 }
  ];

  function resetPlayer() {
    player.x = PLAYER_SPAWN.x; player.y = PLAYER_SPAWN.y;
    player.dir = 0; player.tier = 1;
    player.shield = 3; player.cooldown = 0;
    player.alive = true; player.respawn = 0;
  }

  function spawnEnemy() {
    if (!enemiesQueue.length) return false;
    // 找一个不与现存坦克重叠的出生点
    const free = ENEMY_SPAWNS.filter(p => !tankBlocked(p.x, p.y, null));
    if (!free.length) return false;
    const p = free[Math.floor(Math.random() * free.length)];
    const type = enemiesQueue.shift();
    const e = {
      x: p.x, y: p.y, dir: 2, type,
      speed: ENEMY_SPEED[type], hp: ENEMY_HP[type],
      cooldown: 0.8 + Math.random() * 1.2,
      think: 0, shield: 0, alive: false, // 出生动画中
      carrier: carriers.has(enemiesSpawned),
      flash: 0, tread: 0, moving: false, frozen: false
    };
    enemiesSpawned++;
    enemies.push(e);
    spawnAnims.push({ x: p.x, y: p.y, t: 0, target: e });
    return true;
  }

  /* ================= 子弹 ================= */
  function fireBullet(t, isPlayer) {
    const d = DIR[t.dir];
    const speed = isPlayer ? (t.tier >= 3 ? 420 : 340) : (t.type === 'p' ? 330 : 250);
    const cx = t.x + TANK / 2, cy = t.y + TANK / 2;
    bullets.push({
      x: cx + d.x * (TANK / 2) - 3, y: cy + d.y * (TANK / 2) - 3,
      dir: t.dir, speed, owner: t, player: isPlayer,
      power: isPlayer ? t.tier : 0
    });
    AudioSys.shoot(isPlayer && t.tier >= 3);
  }

  function playerFire() {
    if (!player.alive || player.cooldown > 0) return;
    const maxBullets = player.tier >= 2 ? 2 : 1;
    const mine = bullets.filter(b => b.owner === player).length;
    if (mine >= maxBullets) return;
    player.cooldown = player.tier >= 3 ? 0.28 : 0.38;
    fireBullet(player, true);
  }

  function explode(x, y, big) {
    particles.push({ kind: 'boom', x, y, t: 0, dur: big ? 0.6 : 0.42, big });
    AudioSys.explosion(big);
  }

  function spark(x, y) {
    particles.push({ kind: 'spark', x, y, t: 0, dur: 0.15 });
  }

  /* ================= 道具 ================= */
  function dropPowerup(x, y) {
    const kind = POWERUP_KINDS[Math.floor(Math.random() * POWERUP_KINDS.length)];
    powerups.push({ x, y, kind, t: 0, ttl: 12 });
  }

  function applyPowerup(kind) {
    AudioSys.powerup();
    switch (kind) {
      case 'star':
        player.tier = Math.min(3, player.tier + 1);
        break;
      case 'life':
        lives++; AudioSys.life();
        break;
      case 'bomb':
        for (const e of enemies) {
          if (!e.alive) continue;
          explode(e.x + TANK / 2, e.y + TANK / 2, false);
          score += ENEMY_SCORE[e.type];
        }
        enemies = enemies.filter(e => !e.alive);
        break;
      case 'shovel':
        applyShovel(); shovelTimer = 20;
        break;
      case 'clock':
        freezeTimer = 8; AudioSys.freeze();
        break;
      case 'shield':
        player.shield = 6; AudioSys.shieldOn();
        break;
    }
  }

  function tankOnPowerup() {
    for (let i = powerups.length - 1; i >= 0; i--) {
      const p = powerups[i];
      if (player.x < p.x + 36 && player.x + TANK > p.x && player.y < p.y + 36 && player.y + TANK > p.y) {
        applyPowerup(p.kind);
        powerups.splice(i, 1);
      }
    }
  }

  /* ================= 更新逻辑 ================= */
  function moveTank(t, dir, dt) {
    t.dir = dir;
    t.moving = true;
    const d = DIR[dir];
    const step = t.speed * dt;
    const nx = t.x + d.x * step;
    const ny = t.y + d.y * step;
    if (!tankBlocked(nx, ny, t)) {
      t.x = nx; t.y = ny;
      t.tread += step;
    } else {
      // 尝试贴边滑动：对垂直轴做 1/2 格吸附
      if (d.x !== 0) {
        const snap = Math.round(t.y / CELL) * CELL;
        if (Math.abs(snap - t.y) <= CELL / 2 && !tankBlocked(nx, snap, t)) t.y = snap;
      } else {
        const snap = Math.round(t.x / CELL) * CELL;
        if (Math.abs(snap - t.x) <= CELL / 2 && !tankBlocked(snap, ny, t)) t.x = snap;
      }
    }
  }

  function updatePlayer(dt) {
    if (!player.alive) {
      player.respawn -= dt;
      if (player.respawn <= 0 && lives > 0) resetPlayer();
      return;
    }
    if (player.cooldown > 0) player.cooldown -= dt;
    if (player.shield > 0) player.shield -= dt;
    player.moving = false;

    let dir = -1;
    if (keys['ArrowUp'] || keys['KeyW']) dir = 0;
    else if (keys['ArrowRight'] || keys['KeyD']) dir = 1;
    else if (keys['ArrowDown'] || keys['KeyS']) dir = 2;
    else if (keys['ArrowLeft'] || keys['KeyA']) dir = 3;

    if (dir >= 0) {
      // 转向时吸附到格线，保证能顺利进入走廊
      if (dir !== player.dir) {
        if (dir === 0 || dir === 2) {
          const snap = Math.round(player.x / CELL) * CELL;
          if (Math.abs(snap - player.x) <= 6) player.x = snap;
        } else {
          const snap = Math.round(player.y / CELL) * CELL;
          if (Math.abs(snap - player.y) <= 6) player.y = snap;
        }
      }
      moveTank(player, dir, dt);
    }
    if (keys['Space'] || keys['KeyJ']) playerFire();
    tankOnPowerup();
  }

  function enemyThink(e) {
    const r = Math.random();
    const target = (baseAlive && Math.random() < 0.45)
      ? { x: 12 * CELL, y: 24 * CELL }
      : { x: player.x, y: player.y };
    const dx = target.x - e.x, dy = target.y - e.y;
    let dir;
    if (Math.abs(dx) > Math.abs(dy)) dir = dx > 0 ? 1 : 3;
    else dir = dy > 0 ? 2 : 0;
    if (r < 0.3) dir = Math.floor(Math.random() * 4); // 随机游走
    return dir;
  }

  function updateEnemies(dt) {
    const frozen = freezeTimer > 0;
    if (freezeTimer > 0) freezeTimer -= dt;
    for (const e of enemies) {
      if (!e.alive) continue;
      e.frozen = frozen;
      if (frozen) continue;
      if (e.shield > 0) e.shield -= dt;
      if (e.cooldown > 0) e.cooldown -= dt;
      e.think -= dt;
      if (e.think <= 0) {
        e.dir = enemyThink(e);
        e.think = 0.6 + Math.random() * 1.6;
      }
      e.moving = false;
      moveTank(e, e.dir, dt);
      if (!e.moving) { e.think = 0; } // 撞墙立刻换向
      if (e.cooldown <= 0) {
        // 同排时有更高概率开火
        const aligned = (e.dir === 0 || e.dir === 2)
          ? Math.abs(e.x - player.x) < TANK : Math.abs(e.y - player.y) < TANK;
        if (aligned || Math.random() < 0.35) {
          fireBullet(e, false);
          e.cooldown = e.type === 'p' ? 0.9 + Math.random() : 1.4 + Math.random() * 1.4;
        } else {
          e.cooldown = 0.3;
        }
      }
    }
  }

  function updateBullets(dt) {
    for (let i = bullets.length - 1; i >= 0; i--) {
      const b = bullets[i];
      const d = DIR[b.dir];
      b.x += d.x * b.speed * dt;
      b.y += d.y * b.speed * dt;

      // 边界
      if (b.x < 0 || b.y < 0 || b.x > W - 6 || b.y > H - 6) {
        spark(b.x + 3, b.y + 3);
        bullets.splice(i, 1);
        continue;
      }

      // 地形
      const cells = bulletCells(b);
      let consumed = false;
      for (const [c, r] of cells) {
        if (c < 0 || r < 0 || c >= COLS || r >= ROWS) continue;
        const t = tiles[idx(c, r)];
        if (isBaseCell(c, r) && baseAlive) {
          destroyBase();
          bullets.splice(i, 1);
          consumed = true;
          break;
        }
        if (t === T_BRICK) {
          tiles[idx(c, r)] = T_EMPTY;
          // 高等级炮弹顺带摧毁相邻砖块
          if (b.power >= 2) {
            const d2 = DIR[b.dir];
            const nc = c + d2.x, nr = r + d2.y;
            if (nc >= 0 && nr >= 0 && nc < COLS && nr < ROWS && tiles[idx(nc, nr)] === T_BRICK && !isBaseCell(nc, nr))
              tiles[idx(nc, nr)] = T_EMPTY;
          }
          spark(b.x + 3, b.y + 3);
          AudioSys.hitWall();
          bullets.splice(i, 1);
          consumed = true;
          break;
        }
        if (t === T_STEEL) {
          if (b.power >= 3) {
            tiles[idx(c, r)] = T_EMPTY;
            spark(b.x + 3, b.y + 3);
            AudioSys.hitWall();
          } else {
            spark(b.x + 3, b.y + 3);
            AudioSys.hitWall();
          }
          bullets.splice(i, 1);
          consumed = true;
          break;
        }
      }
      if (consumed) continue;

      // 坦克
      let hit = false;
      const checkEnemy = (e) => {
        if (!e.alive || e === b.owner) return;
        if (b.x < e.x + TANK && b.x + 6 > e.x && b.y < e.y + TANK && b.y + 6 > e.y) {
          if (e.shield > 0) { spark(b.x + 3, b.y + 3); hit = true; return; }
          e.hp--;
          if (e.hp <= 0) {
            e.alive = false;
            explode(e.x + TANK / 2, e.y + TANK / 2, e.type === 'a');
            if (b.player) {
              if (e.carrier) dropPowerup(e.x, e.y);
              score += ENEMY_SCORE[e.type];
            }
            AudioSys.hitTank();
          } else {
            e.flash = 0.1;
            AudioSys.hitTank();
          }
          hit = true;
        }
      };
      const checkPlayer = () => {
        if (!player.alive) return;
        if (b.x < player.x + TANK && b.x + 6 > player.x && b.y < player.y + TANK && b.y + 6 > player.y) {
          hit = true;
          if (player.shield > 0) { spark(b.x + 3, b.y + 3); return; }
          onPlayerDeath();
        }
      };
      if (b.player) {
        for (const e of enemies) { if (hit) break; checkEnemy(e); }
      } else {
        checkPlayer();
        if (!hit) for (const e of enemies) { if (hit) break; checkEnemy(e); } // 敌方互伤
      }
      if (hit) { bullets.splice(i, 1); continue; }

      // 子弹对撞
      for (let j = bullets.length - 1; j >= 0; j--) {
        if (j === i) continue;
        const o = bullets[j];
        if (o.player === b.player) continue;
        if (Math.abs(o.x - b.x) < 6 && Math.abs(o.y - b.y) < 6) {
          bullets.splice(Math.max(i, j), 1);
          bullets.splice(Math.min(i, j), 1);
          i = Math.min(i, j);
          break;
        }
      }
    }
    // 清理死亡敌人（出生动画中的目标除外）
    enemies = enemies.filter(e => e.alive || spawnAnims.some(s => s.target === e));
  }

  function bulletCells(b) {
    // 子弹覆盖的格子（最多 2 个）
    const c0 = Math.floor((b.x + 3) / CELL), r0 = Math.floor((b.y + 3) / CELL);
    const res = [[c0, r0]];
    const pts = [[b.x, b.y], [b.x + 5, b.y], [b.x, b.y + 5], [b.x + 5, b.y + 5]];
    for (const [px, py] of pts) {
      const c = Math.floor(px / CELL), r = Math.floor(py / CELL);
      if (!res.some(([cc, rr]) => cc === c && rr === r)) res.push([c, r]);
    }
    return res;
  }

  function onPlayerDeath() {
    lives--;
    player.alive = false;
    player.respawn = 1.6;
    explode(player.x + TANK / 2, player.y + TANK / 2, true);
    if (lives <= 0) {
      setState('gameover');
      AudioSys.gameOver();
      saveHiscore();
    }
  }

  function destroyBase() {
    if (!baseAlive) return;
    baseAlive = false;
    explode(13 * CELL, 25 * CELL, true);
    AudioSys.baseDestroyed();
    setState('gameover');
    saveHiscore();
  }

  function updateSpawns(dt) {
    for (let i = spawnAnims.length - 1; i >= 0; i--) {
      const s = spawnAnims[i];
      s.t += dt;
      if (s.t >= 1) {
        s.target.alive = true;
        s.target.shield = 0.5;
        spawnAnims.splice(i, 1);
      }
    }
    // 维持场上敌人数量
    const active = enemies.filter(e => e.alive).length + spawnAnims.length;
    if (enemiesQueue.length && active < maxActive && Math.random() < 0.02 + levelTimer * 0.0001) {
      spawnEnemy();
    }
  }

  function updatePowerups(dt) {
    for (let i = powerups.length - 1; i >= 0; i--) {
      const p = powerups[i];
      p.t += dt;
      if (p.t > p.ttl) powerups.splice(i, 1);
    }
    if (shovelTimer > 0) {
      shovelTimer -= dt;
      if (shovelTimer <= 0) restoreShovel();
    }
  }

  function updateParticles(dt) {
    for (let i = particles.length - 1; i >= 0; i--) {
      particles[i].t += dt;
      if (particles[i].t > particles[i].dur) particles.splice(i, 1);
    }
  }

  function levelCleared() {
    return enemiesQueue.length === 0 && enemies.length === 0 && spawnAnims.length === 0;
  }

  function update(dt) {
    time += dt;
    if (state === 'playing') {
      levelTimer += dt;
      updatePlayer(dt);
      updateEnemies(dt);
      updateBullets(dt);
      updateSpawns(dt);
      updatePowerups(dt);
      if (levelCleared()) {
        setState('levelclear');
        AudioSys.levelClear();
        saveHiscore();
      }
    } else if (state === 'levelclear') {
      stateTimer -= dt;
      updateParticles(dt);
      if (stateTimer <= 0) {
        levelIndex++;
        if (levelIndex >= LEVELS.length) {
          setState('victory');
          saveHiscore();
        } else {
          startLevel();
        }
      }
    }
    if (state === 'playing' || state === 'levelclear') updateParticles(dt);
    if (baseFlash > 0) baseFlash -= dt;
    for (const e of enemies) if (e.flash > 0) e.flash -= dt;
  }

  /* ================= 渲染 ================= */
  function drawTile(c, r, t) {
    const x = c * CELL, y = r * CELL;
    if (t === T_BRICK) {
      ctx.fillStyle = '#a5512b';
      ctx.fillRect(x, y, CELL, CELL);
      ctx.fillStyle = '#7a3517';
      // 错缝砖纹
      ctx.fillRect(x, y + 7, CELL, 2);
      ctx.fillRect(x, y + 15, CELL, 2);
      ctx.fillRect(x + 11, y, 2, 7);
      ctx.fillRect(x + 5, y + 9, 2, 6);
      ctx.fillRect(x + 17, y + 9, 2, 6);
      ctx.fillRect(x + 11, y + 17, 2, 7);
    } else if (t === T_STEEL) {
      ctx.fillStyle = '#c9ccd4';
      ctx.fillRect(x, y, CELL, CELL);
      ctx.fillStyle = '#8a8f9c';
      ctx.fillRect(x + 3, y + 3, CELL - 6, CELL - 6);
      ctx.fillStyle = '#eef0f5';
      ctx.fillRect(x + 2, y + 2, 5, 5);
    } else if (t === T_WATER) {
      const f = Math.floor(time * 2) % 2;
      ctx.fillStyle = f ? '#1b4f9e' : '#2060bd';
      ctx.fillRect(x, y, CELL, CELL);
      ctx.fillStyle = f ? '#4d8fd8' : '#3f7ec9';
      ctx.fillRect(x + 4, y + 5 + f * 6, 10, 2);
      ctx.fillRect(x + 10, y + 14 - f * 6, 10, 2);
    }
  }

  function drawTank(t, isPlayer) {
    const x = Math.round(t.x), y = Math.round(t.y);
    let body, tread;
    if (isPlayer) {
      body = player.tier >= 3 ? '#ffd94d' : player.tier === 2 ? '#ffce2e' : '#f5c518';
      tread = '#b8860b';
    } else {
      body = ENEMY_COLOR[t.type];
      tread = '#55555f';
      if (t.carrier && Math.floor(time * 6) % 2 === 0) body = '#ffffff';
    }
    if (t.flash > 0) body = '#ffffff';

    // 履带
    const anim = Math.floor(t.tread / 6) % 2;
    ctx.fillStyle = tread;
    if (t.dir === 0 || t.dir === 2) {
      ctx.fillRect(x, y, 10, TANK);
      ctx.fillRect(x + TANK - 10, y, 10, TANK);
      ctx.fillStyle = '#2b2b31';
      for (let i = 0; i < 6; i++) {
        const yy = y + i * 8 + (anim ? 2 : 0);
        ctx.fillRect(x + 1, yy, 8, 3);
        ctx.fillRect(x + TANK - 9, yy, 8, 3);
      }
    } else {
      ctx.fillRect(x, y, TANK, 10);
      ctx.fillRect(x, y + TANK - 10, TANK, 10);
      ctx.fillStyle = '#2b2b31';
      for (let i = 0; i < 6; i++) {
        const xx = x + i * 8 + (anim ? 2 : 0);
        ctx.fillRect(xx, y + 1, 3, 8);
        ctx.fillRect(xx, y + TANK - 9, 3, 8);
      }
    }

    // 车体
    ctx.fillStyle = body;
    ctx.fillRect(x + 10, y + 10, TANK - 20, TANK - 20);
    ctx.fillStyle = 'rgba(0,0,0,0.25)';
    ctx.fillRect(x + 10, y + TANK - 16, TANK - 20, 6);

    // 炮管
    ctx.fillStyle = body;
    const cx = x + TANK / 2, cy = y + TANK / 2;
    if (t.dir === 0) ctx.fillRect(cx - 3, y - 2, 6, 24);
    else if (t.dir === 1) ctx.fillRect(cx - 2, cy - 3, 26, 6);
    else if (t.dir === 2) ctx.fillRect(cx - 3, cy - 2, 6, 26);
    else ctx.fillRect(x - 2, cy - 3, 26, 6);

    // 炮塔
    ctx.fillStyle = isPlayer ? '#fff3c4' : '#e8e8ee';
    ctx.beginPath();
    ctx.arc(cx, cy, 8, 0, Math.PI * 2);
    ctx.fill();

    // 装甲坦克血量标记
    if (!isPlayer && t.type === 'a' && t.hp < 4) {
      ctx.fillStyle = '#ff5050';
      for (let i = 0; i < 4 - t.hp; i++) ctx.fillRect(x + 4 + i * 5, y + 2, 4, 4);
    }

    // 护盾
    if (t.shield > 0 && Math.floor(time * 8) % 2 === 0) {
      ctx.strokeStyle = '#6ee7ff';
      ctx.lineWidth = 2;
      ctx.strokeRect(x - 3, y - 3, TANK + 6, TANK + 6);
    }
    // 冻结
    if (t.frozen) {
      ctx.fillStyle = 'rgba(140,200,255,0.25)';
      ctx.fillRect(x, y, TANK, TANK);
    }
  }

  function drawBullet(b) {
    ctx.fillStyle = b.player ? '#ffe066' : '#ff8a5c';
    ctx.fillRect(Math.round(b.x), Math.round(b.y), 6, 6);
  }

  function drawBase() {
    const x = 12 * CELL, y = 24 * CELL;
    if (baseAlive) {
      ctx.fillStyle = '#3a2a12';
      ctx.fillRect(x, y, TANK, TANK);
      // 鹰
      ctx.fillStyle = '#f5c518';
      ctx.fillRect(x + 8, y + 6, 32, 8);
      ctx.fillRect(x + 14, y + 14, 20, 12);
      ctx.fillRect(x + 20, y + 26, 8, 14);
      ctx.fillRect(x + 8, y + 30, 8, 6);
      ctx.fillRect(x + 32, y + 30, 8, 6);
      ctx.fillStyle = '#7a2e0e';
      ctx.fillRect(x + 24, y + 8, 6, 5); // 眼睛
    } else {
      ctx.fillStyle = '#222';
      ctx.fillRect(x, y, TANK, TANK);
      ctx.fillStyle = '#555';
      ctx.fillRect(x + 6, y + 10, 14, 10);
      ctx.fillRect(x + 26, y + 22, 12, 14);
    }
  }

  function drawPowerup(p) {
    if (Math.floor(p.t * 4) % 2 === 0 && p.ttl - p.t < 3) return; // 即将消失时闪烁
    const x = p.x, y = p.y;
    ctx.fillStyle = '#111';
    ctx.fillRect(x, y, 36, 36);
    ctx.strokeStyle = '#f5c518';
    ctx.lineWidth = 2;
    ctx.strokeRect(x + 1, y + 1, 34, 34);
    ctx.fillStyle = '#f5c518';
    ctx.font = 'bold 20px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const icon = { star: '★', life: '♥', bomb: '✹', shovel: '⚒', clock: '◷', shield: '⛨' }[p.kind];
    ctx.fillText(icon, x + 18, y + 19);
  }

  function drawParticles() {
    for (const p of particles) {
      const k = p.t / p.dur;
      if (p.kind === 'boom') {
        const r = (p.big ? 34 : 24) * k + 6;
        ctx.fillStyle = k < 0.4 ? '#fff2b0' : k < 0.7 ? '#ff9a3c' : '#c2381f';
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.fillStyle = '#ffe9a0';
        for (let i = 0; i < 4; i++) {
          const a = i * Math.PI / 2 + p.t * 20;
          ctx.fillRect(p.x + Math.cos(a) * 8 * k - 1, p.y + Math.sin(a) * 8 * k - 1, 3, 3);
        }
      }
    }
  }

  function drawSpawnAnims() {
    for (const s of spawnAnims) {
      const cx = s.x + TANK / 2, cy = s.y + TANK / 2;
      const r = 6 + s.t * 20;
      ctx.strokeStyle = Math.floor(s.t * 10) % 2 ? '#6ee7ff' : '#ffffff';
      ctx.lineWidth = 3;
      ctx.beginPath();
      for (let i = 0; i < 8; i++) {
        const a = i * Math.PI / 4 + s.t * 6;
        const px = cx + Math.cos(a) * r, py = cy + Math.sin(a) * r;
        i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.stroke();
    }
  }

  function drawBanner(text, sub) {
    ctx.fillStyle = 'rgba(0,0,0,0.65)';
    ctx.fillRect(0, H / 2 - 70, W, 140);
    ctx.fillStyle = '#f5c518';
    ctx.font = 'bold 42px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, W / 2, H / 2 - 12);
    if (sub) {
      ctx.fillStyle = '#c8c8d8';
      ctx.font = '18px monospace';
      ctx.fillText(sub, W / 2, H / 2 + 36);
    }
  }

  function render() {
    // 背景
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, W, H);

    // 地形（树最后画，作为覆盖层）
    for (let r = 0; r < ROWS; r++)
      for (let c = 0; c < COLS; c++) {
        const t = tiles[idx(c, r)];
        if (t !== T_EMPTY && t !== T_TREE) drawTile(c, r, t);
      }

    drawBase();
    for (const p of powerups) drawPowerup(p);
    drawSpawnAnims();
    for (const e of enemies) if (e.alive) drawTank(e, false);
    if (player.alive && state !== 'title') drawTank(player, true);
    for (const b of bullets) drawBullet(b);
    drawParticles();

    // 树覆盖层
    for (let r = 0; r < ROWS; r++)
      for (let c = 0; c < COLS; c++)
        if (tiles[idx(c, r)] === T_TREE) {
          const x = c * CELL, y = r * CELL;
          ctx.fillStyle = '#1d5c22';
          ctx.fillRect(x, y, CELL, CELL);
          ctx.fillStyle = '#2f8f38';
          ctx.fillRect(x + 3, y + 3, 8, 8);
          ctx.fillRect(x + 13, y + 9, 8, 8);
          ctx.fillRect(x + 7, y + 15, 7, 7);
        }

    if (state === 'paused') drawBanner('已暂停', '按 P 继续 · M 静音');
    if (state === 'levelclear') drawBanner('关卡完成！', LEVELS[levelIndex + 1] ? '即将进入 ' + LEVELS[levelIndex + 1].name : '');
    if (state === 'gameover') drawBanner('游戏结束', '按 R 重新开始 · 得分 ' + score);
    if (state === 'victory') drawBanner('全部通关！', '最终得分 ' + score + ' · 按 R 再来一局');
    if (state === 'title') drawBanner('坦克大战', '点击「开始游戏」');
  }

  /* ================= 状态机 / HUD ================= */
  const $ = id => document.getElementById(id);
  const overlay = $('overlay');

  function setState(s) {
    state = s;
    if (s === 'levelclear') stateTimer = 2.2;
    if (s === 'playing') { AudioSys.startMusic(); }
    else if (s === 'gameover' || s === 'victory' || s === 'title') { AudioSys.stopMusic(); }
  }

  function saveHiscore() {
    if (score > hiscore) {
      hiscore = score;
      try { localStorage.setItem('tankbattle.hiscore', String(hiscore)); } catch (e) {}
    }
  }

  function updateHUD() {
    $('hud-level').textContent = String(Math.min(levelIndex + 1, LEVELS.length));
    $('hud-score').textContent = String(score);
    $('hud-lives').textContent = String(Math.max(0, lives));
    $('hud-enemies').textContent = String(enemiesQueue.length + enemies.filter(e => e.alive).length + spawnAnims.length);
    $('hud-tier').textContent = String(player.tier);
  }

  function startLevel() {
    buildLevel(levelIndex);
    enemies = []; bullets = []; powerups = []; particles = []; spawnAnims = [];
    resetPlayer();
    setState('playing');
    updateHUD();
  }

  function startGame() {
    AudioSys.resume();
    AudioSys.uiSelect();
    score = 0; lives = 3; levelIndex = 0;
    overlay.classList.remove('show');
    startLevel();
  }

  /* ================= 输入 ================= */
  const GAME_KEYS = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'];
  window.addEventListener('keydown', e => {
    if (GAME_KEYS.includes(e.code)) e.preventDefault();
    keys[e.code] = true;
    AudioSys.resume();
    if (e.code === 'KeyP' && (state === 'playing' || state === 'paused')) {
      setState(state === 'playing' ? 'paused' : 'playing');
    }
    if (e.code === 'KeyM') toggleMute();
    if (e.code === 'KeyR' && (state === 'gameover' || state === 'victory')) startGame();
    if (e.code === 'Enter' && state === 'title') startGame();
  });
  window.addEventListener('keyup', e => { keys[e.code] = false; });

  function toggleMute() {
    muted = AudioSys.toggleMuted();
    $('btn-mute').textContent = muted ? '音效：关' : '音效：开';
  }

  $('btn-start').addEventListener('click', startGame);
  $('btn-help').addEventListener('click', () => {
    AudioSys.resume(); AudioSys.uiMove();
    $('help-panel').classList.toggle('hidden');
  });
  $('btn-mute').addEventListener('click', () => { AudioSys.resume(); toggleMute(); });

  /* ================= 主循环（固定时间步） ================= */
  let last = performance.now();
  let acc = 0;

  function frame(now) {
    acc += Math.min(0.1, (now - last) / 1000);
    last = now;
    while (acc >= STEP) {
      update(STEP);
      acc -= STEP;
    }
    render();
    updateHUD();
    requestAnimationFrame(frame);
  }

  buildLevel(0); // 标题页背后铺一张地图作背景
  updateHUD();
  requestAnimationFrame(frame);

  /* 调试/自检钩子（验证脚本用） */
  window.__game = { player, enemies: () => enemies, fireBullet, DIR, CELL, TANK, get bullets() { return bullets; } };
  window.__gameState = () => ({
    state, levelIndex, score, lives, baseAlive,
    player: { x: player.x, y: player.y, alive: player.alive, tier: player.tier },
    enemies: enemies.map(e => ({ x: e.x, y: e.y, dir: e.dir, type: e.type, alive: e.alive, frozen: e.frozen })),
    queue: enemiesQueue.length, anims: spawnAnims.length,
    bullets: bullets.length, particles: particles.length,
    powerups: powerups.map(p => ({ kind: p.kind, x: p.x, y: p.y })),
    shovel: shovelTimer, freeze: freezeTimer
  });
})();
