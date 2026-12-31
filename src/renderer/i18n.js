'use strict';

/**
 * 界面国际化（P3 中英切换）
 *
 * 设计取向：
 *   - 不引入构建工具，也不用给每个节点挂 data-i18n；而是初始化时对 DOM 做一次
 *     文本快照，切换语言时按「中文原文 → 英文」字典整页替换，切回时还原快照。
 *     这样新增文案只要补一条字典即可，不会因为漏加属性而出现半截英文。
 *   - 动态状态文案（setStatus / toast）通过 I18N.tr() 走同一张字典 + 规则表，
 *     调用点不需要关心当前语言。
 *   - 按钮文案一律用全称（如「开始录制」/「Start recording」），不用缩写。
 */
(function () {
  const DICT = {
    // 顶栏与通用
    刷新屏幕: 'Refresh screens',
    语言: 'Language',
    界面语言: 'Interface language',
    跟随系统: 'Follow system',
    '中文（简体）': 'Chinese (Simplified)',

    // 屏幕源与预览
    显示器: 'Display',
    '正在枚举…': 'Enumerating…',
    画面预览: 'Preview',
    选中源后自动预览: 'Preview starts once a source is selected',
    尚未选中采集源: 'No capture source selected',
    自动预览: 'Auto preview',
    刷新预览: 'Refresh preview',

    // 录制参数
    录制参数: 'Recording settings',
    帧率: 'Frame rate',
    视频码率: 'Video bitrate',
    '4 Mbps · 轻量': '4 Mbps · Light',
    '8 Mbps · 标准': '8 Mbps · Standard',
    '12 Mbps · 高清': '12 Mbps · High definition',
    '20 Mbps · 高保真': '20 Mbps · High fidelity',
    '30 Mbps · 母版': '30 Mbps · Master',
    音频来源: 'Audio source',
    '系统声音（回环）': 'System audio (loopback)',
    麦克风: 'Microphone',
    '系统 + 麦克风': 'System + microphone',
    静音: 'Silent',
    开始前倒计时: 'Countdown before start',
    关闭: 'Off',
    '3 秒': '3 seconds',
    '5 秒': '5 seconds',
    '10 秒': '10 seconds',
    麦克风设备: 'Microphone device',
    系统默认: 'System default',

    // 输出
    输出: 'Output',
    目录: 'Folder',
    更换: 'Change',
    打开: 'Open',
    文件名: 'File name',
    恢复默认: 'Reset to default',
    '占位符 {date} {time} {yyyy} {mm} {dd} {hh} {nn} {ss} {source}':
      'Placeholders {date} {time} {yyyy} {mm} {dd} {hh} {nn} {ss} {source}',
    分段: 'Split',
    不按大小切: 'Do not split by size',
    不按时长切: 'Do not split by duration',
    '15 分钟': '15 minutes',
    '30 分钟': '30 minutes',
    '60 分钟': '60 minutes',
    '120 分钟': '120 minutes',
    '任一阈值先到就切新文件（_part2、_part3…），单段损坏不至于丢掉整场。':
      'A new file starts as soon as either limit is reached (_part2, _part3…), so a damaged segment cannot cost you the whole session.',
    转码后: 'After conversion',
    '保留 WebM 原件': 'Keep the WebM original',
    '删除 WebM 原件': 'Delete the WebM original',
    开始录制后最小化本窗口: 'Minimize this window when recording starts',
    '停止后自动转 MP4': 'Convert to MP4 automatically after stopping',
    磁盘写不动时自动降码率: 'Lower the bitrate automatically when the disk cannot keep up',

    // 快捷键设置
    快捷键: 'Hotkey',
    '开始 / 停止快捷键': 'Start / stop hotkey',
    '点这里改快捷键': 'Click to change the hotkey',
    '请按下新的组合键…': 'Press the new key combination…',
    '组合键至少要带 Ctrl 或 Alt': 'The combination needs Ctrl or Alt',
    快捷键已更新: 'Hotkey updated',
    '快捷键注册失败：': 'Hotkey registration failed: ',
    已恢复默认快捷键: 'Default hotkey restored',

    // 崩溃恢复与结果
    上次录制未正常收尾: 'The last recording did not finish cleanly',
    修复: 'Repair',
    定位文件: 'Show file',
    '转 MP4': 'Convert to MP4',
    复制路径: 'Copy path',
    复制文件: 'Copy file',
    打开目录: 'Open folder',
    已复制路径: 'Path copied to clipboard',
    已复制文件: 'File copied to clipboard',
    复制失败: 'Copy failed',

    // 控制条与状态
    就绪: 'Ready',
    开始录制: 'Start recording',
    停止: 'Stop',
    即将开始录制: 'Recording starts in a moment',
    '准备中…': 'Preparing…',
    '倒计时…': 'Counting down…',
    '请求采集权限…': 'Requesting capture permission…',
    '组装轨道…': 'Assembling tracks…',
    '正在保存…': 'Saving…',
    保存异常: 'Save failed',
    已保存: 'Saved',
    '已保存（异常收尾）': 'Saved (finished with errors)',
    '正在修复残留录制…': 'Repairing leftover recording…',
    '正在保存并退出…': 'Saving and quitting…',
    '初始化失败：': 'Initialization failed: ',
    转码中: 'Converting',
    'ffmpeg 转码中…': 'Converting with ffmpeg…',
    转码完成: 'Conversion finished',
    '转码失败：': 'Conversion failed: ',

    // 提示语
    '输出目录不可写': 'Output folder is not writable',
    '已经有录制在进行中': 'A recording is already running'
  };

  const RULES = [
    [/^ffmpeg 转码中…（(\d+)\/(\d+)）$/, (m) => `Converting with ffmpeg… (${m[1]}/${m[2]})`],
    [/^ffmpeg 转码中…（(\d+)\/(\d+)） (\d+)%$/, (m) => `Converting with ffmpeg… (${m[1]}/${m[2]}) ${m[3]}%`],
    [/^转码中 (\d+)\/(\d+)$/, (m) => `Converting ${m[1]}/${m[2]}`],
    [/^转码中…$/, () => 'Converting…'],
    [/^转码完成（(\d+) 段）$/, (m) => `Conversion finished (${m[1]} segments)`],
    [/^共 (\d+) 段 · (.*)$/, (m) => `${m[1]} segments in total · ${m[2]}`],
    [/^(\d+) 段 · (.*)$/, (m) => `${m[1]} segments · ${m[2]}`]
  ];

  let lang = 'zh';
  let textSnapshot = [];
  let attrSnapshot = [];
  const listeners = new Set();

  function translate(text, target) {
    if (target !== 'en' || typeof text !== 'string' || !text) return text;
    const cached = DICT[text];
    if (cached) return cached;
    for (const [re, build] of RULES) {
      const m = text.match(re);
      if (m) return build(m);
    }
    return text;
  }

  /** 动态文案翻译：按当前语言返回可直接上屏的文本 */
  function tr(text) {
    return translate(text, lang);
  }

  function walkTextNodes() {
    const out = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    let node = walker.nextNode();
    while (node) {
      out.push({ node, zh: node.nodeValue });
      node = walker.nextNode();
    }
    return out;
  }

  function snapshotAttrs() {
    const out = [];
    const nodes = document.querySelectorAll('[placeholder], [title]');
    nodes.forEach((el) => {
      const ph = el.getAttribute('placeholder');
      const tt = el.getAttribute('title');
      out.push({ el, ph, tt });
    });
    return out;
  }

  function applyAttr() {
    for (const item of attrSnapshot) {
      if (item.ph) item.el.setAttribute('placeholder', translate(item.ph, lang));
      if (item.tt) item.el.setAttribute('title', translate(item.tt, lang));
    }
  }

  function applyText() {
    for (const item of textSnapshot) {
      if (!item.node) continue;
      const raw = item.zh;
      const lead = raw.match(/^\s*/)[0];
      const tail = raw.match(/\s*$/)[0];
      const core = raw.trim();
      item.node.nodeValue = lead + translate(core, lang) + tail;
    }
  }

  function render() {
    applyText();
    applyAttr();
    document.documentElement.setAttribute('lang', lang === 'en' ? 'en-US' : 'zh-CN');
    for (const fn of listeners) {
      try { fn(lang); } catch { /* 单个订阅者出错不影响其它 */ }
    }
  }

  function init(initial) {
    lang = initial === 'en' ? 'en' : 'zh';
    textSnapshot = walkTextNodes();
    attrSnapshot = snapshotAttrs();
    if (lang === 'en') render();
  }

  function setLang(next) {
    const normalized = next === 'en' ? 'en' : 'zh';
    if (normalized === lang) {
      render();       // 仍重绘一次，保证动态节点与静态节点一致
      return lang;
    }
    lang = normalized;
    render();
    return lang;
  }

  function getLang() {
    return lang;
  }

  function onApply(fn) {
    listeners.add(fn);
  }

  window.I18N = { init, setLang, getLang, tr, onApply };
})();
