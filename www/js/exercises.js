// 动作库 — 数据/媒体来自独立 Cloudflare Pages exercise-lib（exercises-dataset）
// JSON 仅在打开本页时拉取；GIF 点开详情才加载。均不进 SW 预缓存。
(function () {
  'use strict';

  // 动作库 CDN：同域代理 /exlib/*（绕过 CSP connect-src，并避开国内直连 pages.dev）
  // 回源 exercise-lib.pages.dev；EX_CDN 可被 App.exercises.setCdn 覆盖
  var EX_CDN = '/exlib';
  var EX_JSON = EX_CDN + '/exercises.json';

  var _list = null;       // exercises array
  var _loading = false;
  var _part = '';         // body_part filter '' = all
  var _q = '';
  var _showGif = false;
  var _cur = null;

  var PART_LABEL = {
    'chest': '胸', 'back': '背', 'upper legs': '腿', 'lower legs': '小腿',
    'shoulders': '肩', 'upper arms': '手臂', 'lower arms': '前臂',
    'waist': '核心', 'neck': '颈', 'cardio': '有氧'
  };
  var PART_ORDER = ['chest', 'back', 'upper legs', 'shoulders', 'upper arms', 'waist', 'cardio', 'lower legs', 'lower arms', 'neck'];
  var TARGET_LABEL = {
    'abs': '腹肌', 'quads': '股四头肌', 'lats': '背阔肌', 'calves': '小腿',
    'pectorals': '胸肌', 'glutes': '臀肌', 'hamstrings': '腘绳肌', 'adductors': '内收肌',
    'triceps': '三头肌', 'cardiovascular system': '有氧', 'spine': '脊柱',
    'upper back': '上背', 'biceps': '二头肌', 'delts': '三角肌', 'forearms': '前臂',
    'traps': '斜方肌', 'serratus anterior': '前锯肌', 'abductors': '外展肌',
    'levator scapulae': '肩胛提肌'
  };
  var EQUIP_LABEL = {
    'body weight': '自重', 'barbell': '杠铃', 'dumbbell': '哑铃', 'cable': '绳索',
    'kettlebell': '壶铃', 'machine': '器械', 'smith machine': '史密斯机',
    'band': '弹力带', 'resistance band': '阻力带', 'rope': '绳',
    'medicine ball': '药球', 'stability ball': '健身球', 'exercise ball': '健身球',
    'bosu ball': '波速球', 'bench': '凳', 'ez barbell': 'EZ杠铃', 'ez bar': 'EZ杠',
    'olympic barbell': '奥林匹克杠铃', 'sled machine': '雪橇', 'sled': '雪橇',
    'stationary bike': '动感单车', 'elliptical machine': '椭圆机',
    'upper body ergometer': '上肢单车', 'skierg machine': '滑雪机',
    'stepmill machine': '登阶机', 'trap bar': '六角杠', 'hammer': '锤式',
    'lever': '杠杆', 'weighted': '负重', 'assisted': '辅助',
    'wheel roller': '健腹轮', 'roller': '滚轴', 'tire': '轮胎',
    'bosu ball': '波速球', 'preacher bench': '牧师凳',
    'incline bench': '上斜凳', 'decline bench': '下斜凳'
  };
  var MUSCLE_LABEL = {
    'hip flexors': '髋屈肌', 'lower back': '下背', 'pectorals': '胸肌',
    'lats': '背阔肌', 'delts': '三角肌', 'biceps': '二头肌', 'triceps': '三头肌',
    'quads': '股四头肌', 'hamstrings': '腘绳肌', 'glutes': '臀肌',
    'calves': '小腿', 'abs': '腹肌', 'obliques': '腹斜肌', 'traps': '斜方肌',
    'forearms': '前臂', 'adductors': '内收肌', 'abductors': '外展肌',
    'serratus anterior': '前锯肌', 'levator scapulae': '肩胛提肌',
    'spine': '脊柱', 'upper back': '上背', 'rhomboids': '菱形肌',
    'gastrocnemius': '腓肠肌', 'soleus': '比目鱼肌',
    'pectoralis major': '胸大肌', 'pectoralis minor': '胸小肌',
    'erector spinae': '竖脊肌', 'rear deltoid': '三角肌后束',
    'front deltoid': '三角肌前束', 'side deltoid': '三角肌中束',
    'cardiovascular system': '有氧', 'neck': '颈', 'trunk': '躯干',
    'waist': '腰', 'chest': '胸', 'back': '背', 'shoulders': '肩',
    'upper legs': '大腿', 'lower legs': '小腿', 'upper arms': '上臂',
    'lower arms': '前臂', 'arms': '手臂', 'legs': '腿'
  };
  function zhLabel(map, key) {
    if (!key) return '';
    return map[key] || key;
  }
  function displayName(r) {
    return (r && r.name_zh) || (r && r.name) || '';
  }
  function cardHtml(r) {
    return '<button type="button" class="ex-card" data-id="' + esc(r.id) + '" title="' + esc(r.name) + '">' +
      '<img src="' + esc(EX_CDN + '/' + r.img) + '" alt="" loading="lazy" decoding="async" width="180" height="180">' +
      '<div class="ex-n">' + esc(displayName(r)) + '</div>' +
      '<div class="ex-b">' + esc(zhLabel(PART_LABEL, r.body_part)) + ' · ' + esc(zhLabel(TARGET_LABEL, r.target)) + '</div>' +
      '</button>';
  }

  function $(id) { return document.getElementById(id); }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function ensureDom() {
    if ($('exOverlay')) return;
    var wrap = document.createElement('div');
    wrap.innerHTML =
      '<div class="ex-overlay" id="exOverlay">' +
        '<div class="ex-head">' +
          '<button type="button" class="ex-back" id="exBack" aria-label="返回">‹</button>' +
          '<div class="ex-title">📖 动作库<small id="exSubtitle">1324 个动作 · 动画示范</small></div>' +
        '</div>' +
        '<div class="ex-search"><input id="exQ" type="search" placeholder="搜索动作 / 肌群 / 器械…" autocomplete="off"></div>' +
        '<div class="ex-chips" id="exChips"></div>' +
        '<div class="ex-meta" id="exMeta"></div>' +
        '<div class="ex-grid" id="exGrid"><div class="ex-loading">加载动作数据…</div></div>' +
      '</div>' +
      '<div class="ex-detail" id="exDetail">' +
        '<div class="ex-head">' +
          '<button type="button" class="ex-back" id="exDBack" aria-label="返回列表">‹</button>' +
          '<div class="ex-title">动作详情</div>' +
        '</div>' +
        '<div class="ex-d-body" id="exDBody"></div>' +
      '</div>';
    document.body.appendChild(wrap);

    $('exBack').addEventListener('click', closeExercises);
    $('exDBack').addEventListener('click', function () {
      $('exDetail').classList.remove('active');
    });
    var q = $('exQ');
    var t = null;
    q.addEventListener('input', function () {
      clearTimeout(t);
      t = setTimeout(function () {
        _q = q.value.trim().toLowerCase();
        renderGrid();
      }, 120);
    });
  }

  function renderChips() {
    var html = '<button type="button" class="ex-chip' + (_part === '' ? ' active' : '') + '" data-p="">全部</button>';
    for (var i = 0; i < PART_ORDER.length; i++) {
      var p = PART_ORDER[i];
      var n = 0;
      if (_list) {
        for (var j = 0; j < _list.length; j++) if (_list[j].body_part === p) n++;
      }
      if (!n && p !== 'neck') continue;
      html += '<button type="button" class="ex-chip' + (_part === p ? ' active' : '') + '" data-p="' + esc(p) + '">' +
        esc(PART_LABEL[p] || p) + ' ' + n + '</button>';
    }
    var box = $('exChips');
    box.innerHTML = html;
    box.onclick = function (e) {
      var b = e.target.closest('.ex-chip');
      if (!b) return;
      _part = b.getAttribute('data-p') || '';
      renderChips();
      renderGrid();
    };
  }

  function filtered() {
    if (!_list) return [];
    var out = [];
    for (var i = 0; i < _list.length; i++) {
      var r = _list[i];
      if (_part && r.body_part !== _part) continue;
      if (_q) {
        var hay = (r.name + ' ' + (r.name_zh || '') + ' ' + r.zh + ' ' + r.en + ' ' + r.target + ' ' +
          (TARGET_LABEL[r.target] || '') + ' ' +
          r.equipment + ' ' + r.muscle_group + ' ' + r.body_part + ' ' +
          (PART_LABEL[r.body_part] || '')).toLowerCase();
        if (hay.indexOf(_q) === -1) continue;
      }
      out.push(r);
    }
    return out;
  }

  function renderGrid() {
    var grid = $('exGrid');
    if (!_list) {
      grid.innerHTML = '<div class="ex-loading">加载动作数据…</div>';
      return;
    }
    var rows = filtered();
    $('exMeta').textContent = rows.length + ' / ' + _list.length + ' 个动作' +
      (_part ? ' · ' + (PART_LABEL[_part] || _part) : '') +
      (_q ? ' · 「' + _q + '」' : '');
    if (!rows.length) {
      grid.innerHTML = '<div class="ex-empty">没有匹配的动作，换个关键词试试</div>';
      return;
    }
    var html = [];
    // 首屏先渲染 120 个，其余滚动时再补（1324 全量 DOM 也还行，分批更稳）
    var LIMIT = 180;
    var n = Math.min(rows.length, LIMIT);
    for (var i = 0; i < n; i++) {
      html.push(cardHtml(rows[i]));
    }
    if (rows.length > LIMIT) {
      html.push('<div class="ex-empty" id="exMore">还有 ' + (rows.length - LIMIT) +
        ' 个，滚动到底加载更多</div>');
    }
    grid.innerHTML = html.join('');
    grid.onclick = function (e) {
      var c = e.target.closest('.ex-card');
      if (!c) return;
      openDetail(c.getAttribute('data-id'));
    };
    // 滚动加载剩余
    grid.onscroll = null;
    if (rows.length > LIMIT) {
      var shown = LIMIT;
      grid.onscroll = function () {
        if (shown >= rows.length) return;
        if (grid.scrollTop + grid.clientHeight < grid.scrollHeight - 200) return;
        var next = Math.min(rows.length, shown + 120);
        var h = [];
        for (var i = shown; i < next; i++) {
          h.push(cardHtml(rows[i]));
        }
        var more = $('exMore');
        var tmp = document.createElement('div');
        tmp.innerHTML = h.join('');
        while (tmp.firstChild) grid.insertBefore(tmp.firstChild, more || null);
        shown = next;
        if (more) more.textContent = shown >= rows.length ? '' : '还有 ' + (rows.length - shown) + ' 个，继续滚动';
        if (shown >= rows.length && more) more.remove();
      };
    }
  }

  function openDetail(id) {
    var r = null;
    for (var i = 0; i < _list.length; i++) if (_list[i].id === id) { r = _list[i]; break; }
    if (!r) return;
    _cur = r;
    _showGif = false;
    renderDetail();
    $('exDetail').classList.add('active');
  }

  function renderDetail() {
    var r = _cur;
    if (!r) return;
    var mediaUrl = EX_CDN + '/' + (_showGif ? r.gif : r.img);
    var sec = [];
    function muscles(list) {
      return list.map(function (m) { return zhLabel(MUSCLE_LABEL, m); }).join('、');
    }
    if (r.secondary && r.secondary.length) {
      sec.push('<div class="ex-d-sec"><h4>协同肌群</h4><p>' + esc(muscles(r.secondary)) + '</p></div>');
    }
    if (r.muscle_group) {
      sec.push('<div class="ex-d-sec"><h4>主要肌群</h4><p>' + esc(zhLabel(MUSCLE_LABEL, r.muscle_group)) + '</p></div>');
    }
    var titleZh = displayName(r);
    var subLine = r.name_zh ? r.name : r.en;
    $('exDBody').innerHTML =
      '<div class="ex-d-media">' +
        '<img id="exDMedia" src="' + esc(mediaUrl) + '" alt="' + esc(titleZh) + '">' +
        '<div class="ex-play-hint" id="exPlayHint">' +
          (_showGif ? '动图演示中 · 点图片看静态图' : '点图片播放动画示范') +
        '</div>' +
      '</div>' +
      '<h2 class="ex-d-name">' + esc(titleZh) + '</h2>' +
      '<p class="ex-d-en">' + esc(subLine) + '</p>' +
      '<div class="ex-d-tags">' +
        '<span class="ex-d-tag">部位 ' + esc(zhLabel(PART_LABEL, r.body_part)) + '</span>' +
        '<span class="ex-d-tag">目标 ' + esc(zhLabel(TARGET_LABEL, r.target)) + '</span>' +
        '<span class="ex-d-tag">器械 ' + esc(zhLabel(EQUIP_LABEL, r.equipment)) + '</span>' +
      '</div>' +
      '<div class="ex-d-sec"><h4>动作说明</h4><p>' + esc(r.zh) + '</p></div>' +
      sec.join('') +
      '<div class="ex-attr">' +
        '动图与缩略图 © <a href="https://gymvisual.com/" target="_blank" rel="noopener">Gym visual</a> · ' +
        '数据来自 <a href="https://github.com/hasaneyldrm/exercises-dataset" target="_blank" rel="noopener">exercises-dataset</a>（MIT）。' +
        '媒体按 180×180 分发并保留署名。' +
      '</div>';
    $('exDMedia').onclick = function () {
      _showGif = !_showGif;
      renderDetail();
    };
  }

  function ensureData() {
    if (_list || _loading) return;
    _loading = true;
    fetch(EX_JSON, { cache: 'force-cache' })
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .then(function (doc) {
        _list = doc.exercises || [];
        _loading = false;
        if ($('exSubtitle')) {
          $('exSubtitle').textContent = _list.length + ' 个动作 · 动画示范';
        }
        renderChips();
        renderGrid();
      })
      .catch(function (err) {
        _loading = false;
        var grid = $('exGrid');
        if (grid) {
          grid.innerHTML = '<div class="ex-empty">动作数据加载失败（' + esc(err.message || '网络错误') +
            '）。<br>地址：' + esc(EX_JSON) + '<br>请检查网络后重试。<br><button type="button" class="ex-chip" id="exRetry" style="margin-top:12px">重试</button></div>';
        }
        var rb = $('exRetry');
        if (rb) rb.onclick = function () {
          _loading = false;
          $('exGrid').innerHTML = '<div class="ex-loading">加载动作数据…</div>';
          ensureData();
        };
      });
  }

  function openExercises() {
    ensureDom();
    ensureData();
    $('exOverlay').classList.add('active');
    if (_list) {
      renderChips();
      renderGrid();
    }
    document.body.style.overflow = 'hidden';
  }

  function closeExercises() {
    var o = $('exOverlay');
    if (o) o.classList.remove('active');
    var d = $('exDetail');
    if (d) d.classList.remove('active');
    document.body.style.overflow = '';
  }

  // 对外
  window.openExercises = openExercises;
  window.closeExercises = closeExercises;
  App.exercises = { open: openExercises, close: closeExercises, setCdn: function (u) { EX_CDN = u; EX_JSON = u.replace(/\/$/, '') + '/exercises.json'; } };
})();
