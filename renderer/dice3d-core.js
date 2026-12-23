'use strict';

/**
 * Ядро 3D-рендерера костей: геометрия полиэдров, повороты, отрисовка,
 * физика броска и цикл анимации одной кости.
 *
 * От DOM не зависит: работает и на основном потоке (dice3d.js), и внутри
 * Web Worker (dice3d-worker.js подключает его через importScripts).
 * Скины, выбор скина и цикл живут здесь; контроллер (mount, Worker,
 * fallback, reduced-motion) — в dice3d.js.
 */
(function (root) {
  /** Скины: тело кости (светлая и тёмная половины градиента по освещению),
   *  цвет кромок и цифр. Выбор хранит приложение, по умолчанию золото. */
  const SKINS = {
    gold: { label: 'Золото', light: [236, 202, 134], dark: [96, 58, 22], ink: 'rgba(74, 45, 16, 0.92)', value: '#2a1a0d' },
    night: { label: 'Ночь', light: [126, 136, 156], dark: [22, 26, 36], ink: 'rgba(8, 10, 16, 0.9)', value: '#e9edf5' },
    ruby: { label: 'Рубин', light: [216, 98, 88], dark: [86, 16, 22], ink: 'rgba(42, 6, 10, 0.9)', value: '#ffeae6' },
    emerald: { label: 'Изумруд', light: [112, 192, 142], dark: [16, 66, 44], ink: 'rgba(6, 30, 18, 0.9)', value: '#eafff2' },
    sapphire: { label: 'Сапфир', light: [110, 142, 222], dark: [20, 34, 90], ink: 'rgba(8, 14, 42, 0.9)', value: '#e9efff' },
    bone: { label: 'Кость', light: [238, 230, 210], dark: [118, 102, 78], ink: 'rgba(58, 48, 34, 0.9)', value: '#3a2f1e' }
  };
  let skin = SKINS.gold;

  function setSkin(id) {
    skin = SKINS[id] || SKINS.gold;
  }

  const LIGHT = normalize([-0.45, 0.72, 0.62]);
  const CACHE = new Map();

  function normalize(vector) {
    const length = Math.hypot(vector[0], vector[1], vector[2]) || 1;
    return [vector[0] / length, vector[1] / length, vector[2] / length];
  }

  function subtract(a, b) {
    return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  }

  function cross(a, b) {
    return [
      a[1] * b[2] - a[2] * b[1],
      a[2] * b[0] - a[0] * b[2],
      a[0] * b[1] - a[1] * b[0]
    ];
  }

  function dot(a, b) {
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  }

  function tetrahedron() {
    return {
      vertices: [[1, 1, 1], [1, -1, -1], [-1, 1, -1], [-1, -1, 1]],
      faces: [[0, 1, 2], [0, 3, 1], [0, 2, 3], [1, 3, 2]]
    };
  }

  function cube() {
    return {
      vertices: [
        [-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1],
        [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]
      ],
      faces: [
        [0, 1, 2, 3], [5, 4, 7, 6], [4, 0, 3, 7],
        [1, 5, 6, 2], [3, 2, 6, 7], [4, 5, 1, 0]
      ]
    };
  }

  function octahedron() {
    return {
      vertices: [
        [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]
      ],
      faces: [
        [0, 2, 4], [0, 4, 3], [0, 3, 5], [0, 5, 2],
        [1, 4, 2], [1, 3, 4], [1, 5, 3], [1, 2, 5]
      ]
    };
  }

  function icosahedron() {
    const phi = (1 + Math.sqrt(5)) / 2;
    return {
      vertices: [
        [-1, phi, 0], [1, phi, 0], [-1, -phi, 0], [1, -phi, 0],
        [0, -1, phi], [0, 1, phi], [0, -1, -phi], [0, 1, -phi],
        [phi, 0, -1], [phi, 0, 1], [-phi, 0, -1], [-phi, 0, 1]
      ],
      faces: [
        [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11],
        [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
        [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9],
        [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]
      ]
    };
  }

  /** d10 и d12: бипирамида с нужным числом граней. */
  function bipyramid(count) {
    const vertices = [[0, 1.05, 0], [0, -1.05, 0]];
    for (let index = 0; index < count; index += 1) {
      const angle = (index / count) * Math.PI * 2;
      vertices.push([Math.cos(angle), 0, Math.sin(angle)]);
    }
    const faces = [];
    for (let index = 0; index < count; index += 1) {
      const next = (index + 1) % count;
      faces.push([0, 2 + index, 2 + next]);
      faces.push([1, 2 + next, 2 + index]);
    }
    return { vertices, faces };
  }

  function geometry(sides) {
    if (CACHE.has(sides)) return CACHE.get(sides);
    let shape;
    if (sides === 4) shape = tetrahedron();
    else if (sides === 8) shape = octahedron();
    else if (sides === 10) shape = bipyramid(5);
    else if (sides === 12) shape = bipyramid(6);
    else if (sides === 20) shape = icosahedron();
    else shape = cube();
    const radius = Math.max(...shape.vertices.map((vertex) => Math.hypot(...vertex))) || 1;
    shape.vertices = shape.vertices.map((vertex) => vertex.map((value) => value / radius));
    CACHE.set(sides, shape);
    return shape;
  }

  function rotate(vertex, ax, ay, az) {
    let [x, y, z] = vertex;
    let cos = Math.cos(ay);
    let sin = Math.sin(ay);
    [x, z] = [x * cos + z * sin, -x * sin + z * cos];
    cos = Math.cos(ax);
    sin = Math.sin(ax);
    [y, z] = [y * cos - z * sin, y * sin + z * cos];
    cos = Math.cos(az);
    sin = Math.sin(az);
    [x, y] = [x * cos - y * sin, x * sin + y * cos];
    return [x, y, z];
  }

  function project(vertex, size, lift = 0, shift = 0) {
    const camera = 4.2;
    const factor = camera / (camera - vertex[2]);
    // Камера отъезжает, пока кость в воздухе: весь полёт вместе с тенью
    // влезает в канвас, и ни один кадр не обрезается по краям.
    const scale = (size * 0.3) / (1 + 0.5 * lift);
    return [
      size / 2 + shift + vertex[0] * scale * factor,
      size / 2 - lift * size * 0.28 - vertex[1] * scale * factor
    ];
  }

  function shade(intensity) {
    const mix = Math.max(0, Math.min(1, intensity));
    return `rgb(${Math.round(skin.dark[0] + (skin.light[0] - skin.dark[0]) * mix)}, `
      + `${Math.round(skin.dark[1] + (skin.light[1] - skin.dark[1]) * mix)}, `
      + `${Math.round(skin.dark[2] + (skin.light[2] - skin.dark[2]) * mix)})`;
  }

  function polygonArea(points) {
    let area = 0;
    for (let index = 0; index < points.length; index += 1) {
      const current = points[index];
      const next = points[(index + 1) % points.length];
      area += current[0] * next[1] - next[0] * current[1];
    }
    return Math.abs(area) / 2;
  }

  function polygonInradius(points, cx, cy) {
    let min = Infinity;
    for (let index = 0; index < points.length; index += 1) {
      const a = points[index];
      const b = points[(index + 1) % points.length];
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const distance = Math.abs(
        (b[1] - a[1]) * cx - (b[0] - a[0]) * cy + b[0] * a[1] - b[1] * a[0]
      ) / length;
      min = Math.min(min, distance);
    }
    return Number.isFinite(min) ? min : 0;
  }

  function uprightAngle(points, cx, cy) {
    let best = null;
    let bestLength = 0;
    for (let index = 0; index < points.length; index += 1) {
      const a = points[index];
      const b = points[(index + 1) % points.length];
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (length > bestLength) {
        bestLength = length;
        best = [b[0] - a[0], b[1] - a[1]];
      }
    }
    if (!best) return 0;
    let angle = Math.atan2(best[1], best[0]);
    // Держим цифру читаемой: не вверх ногами.
    if (angle > Math.PI / 2) angle -= Math.PI;
    if (angle < -Math.PI / 2) angle += Math.PI;
    return angle;
  }

  function pointInside(points, x, y) {
    let inside = false;
    for (let index = 0, previous = points.length - 1; index < points.length; previous = index++) {
      const [xi, yi] = points[index];
      const [xj, yj] = points[previous];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
        inside = !inside;
      }
    }
    return inside;
  }

  function boxFits(points, cx, cy, halfWidth, halfHeight, angle) {
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        const x = cx + sx * halfWidth * cos - sy * halfHeight * sin;
        const y = cy + sx * halfWidth * sin + sy * halfHeight * cos;
        if (!pointInside(points, x, y)) return false;
      }
    }
    return true;
  }

  function bestAngle(points, cx, cy, halfWidth, halfHeight, preferred) {
    // Сначала пробуем ровную цифру: она читается лучше всего. Если не влезает
    // в узкую грань — доворачиваем по длинной стороне.
    for (const angle of [0, preferred, preferred + Math.PI / 2, preferred - Math.PI / 2]) {
      if (boxFits(points, cx, cy, halfWidth, halfHeight, angle)) return angle;
    }
    return preferred;
  }

  function faceNormal(shape, faceIndex) {
    const indices = shape.faces[faceIndex];
    const points = indices.map((index) => shape.vertices[index]);
    let normal = normalize(cross(subtract(points[1], points[0]), subtract(points[2], points[0])));
    const centroid = points.reduce(
      (sum, point) => [sum[0] + point[0], sum[1] + point[1], sum[2] + point[2]],
      [0, 0, 0]
    ).map((value) => value / points.length);
    if (dot(normal, centroid) < 0) normal = normal.map((value) => -value);
    return normal;
  }

  /**
   * Поворот, при котором выбранная грань смотрит прямо на игрока.
   * Сначала нормаль грани приводится к +Z, затем грань доворачивается
   * вокруг Z так, чтобы её длинное ребро легло горизонтально.
   */
  function finalOrientation(shape, faceIndex) {
    const indices = shape.faces[faceIndex];
    const points = indices.map((index) => shape.vertices[index]);
    const normal = faceNormal(shape, faceIndex);
    const ay = Math.atan2(-normal[0], normal[2]);
    const ax = Math.atan2(normal[1], Math.hypot(normal[0], normal[2]));
    const flat = points.map((point) => rotate(point, ax, ay, 0));
    let edge = null;
    let longest = 0;
    for (let index = 0; index < flat.length; index += 1) {
      const a = flat[index];
      const b = flat[(index + 1) % flat.length];
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const length = dx * dx + dy * dy;
      if (length > longest) {
        longest = length;
        edge = [dx, dy];
      }
    }
    let az = 0;
    if (edge) {
      // Ведём ребро слева направо, чтобы цифра не оказалась вверх ногами.
      const dx = edge[0] < 0 ? -edge[0] : edge[0];
      const dy = edge[0] < 0 ? -edge[1] : edge[1];
      az = -Math.atan2(dy, dx);
    }
    return { ax, ay, az };
  }

  function drawValue(context, face, size, value, alpha = 1) {
    const points = face.projected;
    const text = String(value);
    if (!text || points.length < 3 || face.inradius < 2) return;
    const fontSize = Math.min(
      size * 0.28,
      face.inradius * 1.25 / (text.length > 1 ? 1.15 : 1)
    );
    if (fontSize < 5) return;
    const halfWidth = fontSize * 0.32 * text.length;
    const halfHeight = fontSize * 0.6;
    const angle = bestAngle(points, face.cx, face.cy, halfWidth, halfHeight, face.edgeAngle);

    context.save();
    context.globalAlpha = alpha;
    context.beginPath();
    points.forEach(([x, y], index) => {
      if (index === 0) context.moveTo(x, y);
      else context.lineTo(x, y);
    });
    context.closePath();
    context.clip();
    context.translate(face.cx, face.cy);
    context.rotate(angle);
    context.font = `700 ${fontSize}px "Cormorant SC", Georgia, serif`;
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.fillStyle = skin.value;
    context.fillText(text, 0, 0);
    context.restore();
  }

  function draw(context, shape, size, ax, ay, az, value, showValue, target, lift = 0, shift = 0, valueAlpha = 1) {
    context.clearRect(0, 0, size, size);

    const glow = context.createRadialGradient(
      size / 2, size / 2, size * 0.12,
      size / 2, size / 2, size * 0.54
    );
    glow.addColorStop(0, `rgba(${skin.light[0]}, ${skin.light[1]}, ${skin.light[2]}, 0.22)`);
    glow.addColorStop(1, `rgba(${skin.light[0]}, ${skin.light[1]}, ${skin.light[2]}, 0)`);
    context.fillStyle = glow;
    context.fillRect(0, 0, size, size);

    // Тень на столе: пока кость в воздухе, она шире и мягче.
    const air = Math.max(0, Math.min(1, lift));
    context.save();
    context.translate(size / 2 + shift, size * 0.88);
    context.scale(1, 0.28);
    const shadowRadius = size * (0.30 + 0.14 * air);
    const shadow = context.createRadialGradient(0, 0, 0, 0, 0, shadowRadius);
    shadow.addColorStop(0, `rgba(0, 0, 0, ${0.46 * (1 - 0.55 * air)})`);
    shadow.addColorStop(1, 'rgba(0, 0, 0, 0)');
    context.fillStyle = shadow;
    context.beginPath();
    context.arc(0, 0, shadowRadius, 0, Math.PI * 2);
    context.fill();
    context.restore();

    const rotated = shape.vertices.map((vertex) => rotate(vertex, ax, ay, az));
    const faces = shape.faces.map((indices, index) => {
      const points = indices.map((vertexIndex) => rotated[vertexIndex]);
      let normal = normalize(cross(subtract(points[1], points[0]), subtract(points[2], points[0])));
      const centroid = points.reduce(
        (sum, point) => [sum[0] + point[0], sum[1] + point[1], sum[2] + point[2]],
        [0, 0, 0]
      ).map((value) => value / points.length);
      // Наружу, а не внутрь: иначе передние грани получают тень, и кость
      // выглядит тёмным силуэтом с золотым ободком.
      if (dot(normal, centroid) < 0) normal = normal.map((value) => -value);
      const depth = points.reduce((sum, point) => sum + point[2], 0) / points.length;
      return { index, points, normal, depth };
    }).sort((left, right) => left.depth - right.depth);

    const line = Math.max(1, size * 0.014);
    for (const face of faces) {
      const projected = face.points.map((point) => project(point, size, lift, shift));
      face.projected = projected;
      face.area = polygonArea(projected);
      context.beginPath();
      projected.forEach(([x, y], index) => {
        if (index === 0) context.moveTo(x, y);
        else context.lineTo(x, y);
      });
      context.closePath();
      const light = 0.32 + 0.68 * Math.max(0, dot(face.normal, LIGHT));
      context.fillStyle = shade(light);
      context.fill();
      context.strokeStyle = skin.ink;
      context.lineWidth = line;
      context.stroke();

      // Тонкий блик на гранях, повёрнутых к свету.
      if (face.normal[2] > 0.25) {
        context.strokeStyle = 'rgba(255, 244, 210, 0.34)';
        context.lineWidth = Math.max(0.6, line * 0.5);
        context.stroke();
      }
    }

    // Вспышка вокруг кости, пока число проступает: результат «зажигается».
    if (showValue && valueAlpha < 1) {
      const flash = context.createRadialGradient(
        size / 2, size / 2, size * 0.08,
        size / 2, size / 2, size * (0.34 + 0.2 * valueAlpha)
      );
      flash.addColorStop(0, `rgba(${skin.light[0]}, ${skin.light[1]}, ${skin.light[2]}, ${0.4 * (1 - valueAlpha)})`);
      flash.addColorStop(1, `rgba(${skin.light[0]}, ${skin.light[1]}, ${skin.light[2]}, 0)`);
      context.fillStyle = flash;
      context.fillRect(0, 0, size, size);
    }

    if (!showValue || !value) return;
    const front = faces.find((face) => face.index === target);
    if (!front || !front.projected) return;
    const cx = front.projected.reduce((sum, point) => sum + point[0], 0) / front.projected.length;
    const cy = front.projected.reduce((sum, point) => sum + point[1], 0) / front.projected.length;
    front.cx = cx;
    front.cy = cy;
    front.edgeAngle = uprightAngle(front.projected, cx, cy);
    front.inradius = Math.min(
      polygonInradius(front.projected, cx, cy),
      polygonArea(front.projected) / 8
    );
    drawValue(context, front, size, value, valueAlpha);
  }

  // --- Физика броска --------------------------------------------------------
  // Бросок как в Baldur's Gate 3: кость влетает из-за кадра с краю стола,
  // кувыркается всем корпусом, отскакивает от стола два-три раза, сохраняя
  // горизонтальный импульс, скользит по столу по инерции и затихает у центра
  // кадра. Каждый удар подкручивает вращение случайным моментом импульса,
  // а ось кувырка медленно прецессирует, чтобы кость не крутилась
  // пропеллером вокруг одной оси.

  const GRAVITY = 20;
  const RESTITUTION = 0.46;
  const AIR_DRAG = 0.6;
  const TABLE_DRAG = 6;
  const FRICTION = 3.0;

  function createThrowState(mini) {
    const side = Math.random() < 0.5 ? -1 : 1;
    return {
      ax: 0,
      ay: 0,
      az: 0,
      height: mini ? 0.35 : 0.9,
      velocity: mini ? -1.2 : -2.6,
      x: side * (mini ? 0.3 : 0.8),
      vx: -side * (mini ? 0.9 : 1.6),
      wx: (Math.random() * 2 - 1) * 26,
      wy: (Math.random() * 2 - 1) * 30,
      wz: (Math.random() * 2 - 1) * 14,
      restAt: 0,
      targetX: 0
    };
  }

  /** Один подшаг физики фиксированного размера; restAt/targetX в состоянии. */
  function stepPhysics(state, step, elapsed) {
    const air = state.height > 0.0005 || state.velocity > 0;
    const decay = Math.exp(-(air ? AIR_DRAG : TABLE_DRAG) * step);
    state.wx *= decay;
    state.wy *= decay;
    state.wz *= decay;
    if (air) {
      // Прецессия: вектор угловой скорости медленно уходит вбок, кувырок
      // выглядит хаотичным, как у реальной подброшенной кости.
      const p = 1.6 * step;
      const cos = Math.cos(p);
      const sin = Math.sin(p);
      const nwx = state.wx * cos + state.wz * sin;
      state.wz = -state.wx * sin + state.wz * cos;
      state.wx = nwx;
    }
    state.ax += state.wx * step;
    state.ay += state.wy * step;
    state.az += state.wz * step;

    // Горизонталь: в воздухе кость несёт импульс броска, на столе её
    // останавливает постоянное трение (кулоновское, не экспоненциальное).
    state.x += state.vx * step;
    if (state.restAt) {
      // После остановки кость доезжает к точке у центра кадра.
      state.x += (state.targetX - state.x) * Math.min(1, 6 * step);
      state.vx = 0;
    } else if (air) {
      state.vx *= Math.exp(-0.5 * step);
    } else if (state.vx !== 0) {
      const drop = FRICTION * step;
      state.vx = Math.abs(state.vx) <= drop ? 0 : state.vx - Math.sign(state.vx) * drop;
    }

    state.velocity -= GRAVITY * step;
    state.height += state.velocity * step;
    if (state.height <= 0) {
      state.height = 0;
      const impact = -state.velocity;
      if (impact > 0.9) {
        // Удар: стол отбивает кость вверх, гасит горизонталь и случайным
        // моментом импульса подкручивает вращение — каждый отскок
        // кувыркается по-своему.
        state.velocity = impact * RESTITUTION;
        const kick = Math.min(7, impact * 1.6);
        state.wx += (Math.random() * 2 - 1) * kick;
        state.wy += (Math.random() * 2 - 1) * kick;
        state.wz += (Math.random() * 2 - 1) * kick * 0.6;
        state.vx = state.vx * 0.7 + (Math.random() * 2 - 1) * 0.05;
      } else {
        state.velocity = 0;
        // Кость «легла», только когда перестала и скользить.
        if (!state.restAt && Math.abs(state.vx) < 0.05) {
          state.restAt = elapsed;
          state.targetX = (Math.random() * 2 - 1) * 0.05;
        }
      }
    }
  }

  // Кратчайший поворот между углами, чтобы доводка не крутила лишний оборот.
  function shortest(from, to) {
    let delta = (to - from) % (Math.PI * 2);
    if (delta > Math.PI) delta -= Math.PI * 2;
    if (delta < -Math.PI) delta += Math.PI * 2;
    return delta;
  }

  function nowMs() {
    return root.performance && root.performance.now ? root.performance.now() : Date.now();
  }

  /**
   * Цикл анимации одной кости. schedule/cancel передаёт вызывающая сторона
   * (requestAnimationFrame на основном потоке, rAF или таймер внутри Worker).
   * Цикл сам останавливается, как только кость села и результат проявился:
   * в покое кадры не тратятся. dt клампится и режется на фиксированные
   * подшаги, чтобы при фризе вкладки кость не улетала.
   */
  function createAnimation(options) {
    const context = options.context;
    const size = options.size;
    const mini = Boolean(options.mini);
    const shape = geometry(Number(options.sides) || 20);
    const target = 0;
    const final = finalOrientation(shape, target);
    // Лёгкий наклон: грань остаётся к игроку, но у куба и тетраэдра
    // появляется глубина, а не фронтальный квадрат.
    const finalX = final.ax + (mini ? 0.06 : 0.14);
    const finalY = final.ay + (mini ? 0.08 : 0.2);
    const finalZ = final.az;
    const settleTime = mini ? 0.26 : 0.42;
    const restCap = mini ? 1.3 : 1.9;
    const state = createThrowState(mini);
    const started = options.started;
    const schedule = options.schedule;
    const cancel = options.cancel;
    const isAttached = options.isAttached || (() => true);
    const onOver = options.onOver || null;
    let last = started;
    // Число может прийти сразу с mount (готовый результат) или позже через
    // setValue (ответ сервера).
    let pendingValue = options.value ? String(options.value) : null;
    let attachAt = 0;
    let frame = 0;

    const tick = (now) => {
      if (!isAttached()) return;
      const elapsed = (now - started) / 1000;
      let remaining = Math.min(0.05, (now - last) / 1000);
      last = now;

      while (remaining > 0) {
        const step = Math.min(remaining, 1 / 120);
        remaining -= step;
        stepPhysics(state, step, elapsed);
      }

      // Если окно было свёрнуто и кадры не шли, не ждём физику вечно:
      // доводим кость к грани по времени.
      if (!state.restAt && elapsed > restCap) state.restAt = elapsed;

      // Доводка к выигравшей грани идёт как трение: быстро в начале,
      // плавно в конце.
      const settle = state.restAt ? Math.min(1, (elapsed - state.restAt) / settleTime) : 0;
      const eased = 1 - (1 - settle) ** 3;
      const ax = state.ax + shortest(state.ax, finalX) * eased;
      const ay = state.ay + shortest(state.ay, finalY) * eased;
      const az = state.az + shortest(state.az, finalZ) * eased;
      // Число проступает после остановки, а не вспыхивает.
      const fade = state.restAt && pendingValue && elapsed - state.restAt >= settleTime
        ? Math.min(1, (elapsed - Math.max(state.restAt + settleTime, attachAt)) / 0.18)
        : 0;
      // Без числа кадр останавливается сразу после доводки, иначе кость
      // без результата крутилась бы все шесть секунд зря.
      const over = pendingValue
        ? fade >= 1
        : state.restAt && elapsed - state.restAt > settleTime + 0.1;

      const showValue = !mini && Boolean(pendingValue) && fade > 0;
      draw(context, shape, size, ax, ay, az, pendingValue, showValue, target, state.height, state.x * size * 0.3, fade);

      if (!over) {
        frame = schedule(tick);
      } else if (onOver) {
        onOver();
      }
    };

    return {
      start() {
        frame = schedule(tick);
      },
      setValue(next) {
        if (!next || pendingValue) return;
        pendingValue = String(next);
        attachAt = (nowMs() - started) / 1000;
        cancel(frame);
        frame = schedule(tick);
      },
      stop() {
        cancel(frame);
      },
      hasValue() {
        return Boolean(pendingValue);
      }
    };
  }

  root.DnDDice3DCore = {
    SKINS,
    setSkin,
    geometry,
    finalOrientation,
    draw,
    createThrowState,
    stepPhysics,
    createAnimation
  };
}(typeof self !== 'undefined' ? self : globalThis));