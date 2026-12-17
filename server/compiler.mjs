/**
 * 编译层：自然语言用例 -> DSL 步骤。
 *
 * 两条路径：
 *   1) 配了 LLM（OpenAI 兼容接口）就走大模型，输出严格 JSON；
 *   2) 没配就走规则解析，保证离线也能跑通链路。
 *
 * 关键点：LLM 的输出仍然要过 dsl.validateCase 校验，不合法的步骤不进入执行。
 */

const LLM_BASE_URL = process.env.LLM_BASE_URL || '';
const LLM_API_KEY = process.env.LLM_API_KEY || '';
const LLM_MODEL = process.env.LLM_MODEL || '';

export function llmEnabled() {
  return Boolean(LLM_BASE_URL && LLM_API_KEY && LLM_MODEL);
}

const stripNoise = (line) =>
  line
    .replace(/^\s*(\d+[.、)]|[-*•])\s*/, '') // 编号 / 列表符
    .replace(/^\s*步骤\s*[一二三四五六七八九十\d]+\s*[:：]\s*/, '')
    .replace(/[。；;]\s*$/, '')
    .trim();

/** 抽出引号里的内容，中文的「」《》""'' 都算 */
export function quoted(text) {
  const m = text.match(/[「『《"“']([^」』》"”']+)[」』》"”']/);
  return m ? m[1].trim() : '';
}

export function unquote(text) {
  return text.replace(/[「」『』《》"“”'‘’]/g, '').trim();
}

/**
 * 规则编译器。返回 { steps, unparsed }。
 * 规则覆盖不全会把行丢进 unparsed，交给人工/LLM 补，而不是猜。
 */
export function compileByRules(text) {
  const steps = [];
  const unparsed = [];

  const lines = String(text || '')
    .split(/\r?\n/)
    .map(stripNoise)
    .filter((l) => l && !l.startsWith('#'));

  for (const line of lines) {
    // 在「搜索框」输入 华为
    let m = line.match(/^在\s*(.+?)\s*(?:中|里)?\s*(?:输入|填写|键入)\s*(.+)$/);
    if (m) {
      steps.push({ action: 'input', target: m[1].trim(), value: unquote(m[2]) });
      continue;
    }

    // 输入 华为 到 搜索框
    m = line.match(/^(?:输入|填写|键入)\s*(.+?)\s*(?:到|至|进)\s*(.+)$/);
    if (m) {
      steps.push({ action: 'input', target: m[2].trim(), value: unquote(m[1]) });
      continue;
    }

    // 打开 / 访问 / 进入 <url>
    m = line.match(/^(?:打开|访问|进入|跳转到?|goto|open|visit)\s*(.+)$/i);
    if (m) {
      steps.push({ action: 'goto', url: unquote(m[1]) });
      continue;
    }

    // 断言 ... 不可见
    m = line.match(/^(?:断言|确认|检查|校验|assert)\s*(.+?)\s*(?:不可见|不存在|隐藏)$/i);
    if (m) {
      steps.push({ action: 'assert', target: m[1].trim(), assert: { type: 'hidden' } });
      continue;
    }

    // 断言 ... 可见 / 存在 / 出现 / 显示
    m = line.match(/^(?:断言|确认|检查|校验|assert)\s*(.+?)\s*(?:可见|存在|出现|显示)$/i);
    if (m) {
      steps.push({ action: 'assert', target: m[1].trim(), assert: { type: 'visible' } });
      continue;
    }

    // 断言 ... 文本 / 内容 为 / 包含 xxx
    m = line.match(/^(?:断言|确认|检查|校验|assert)\s*(.+?)\s*(?:的)?\s*(?:文本|内容|文案)?\s*(?:为|是|等于|包含)\s*(.+)$/i);
    if (m) {
      const raw = m[2].trim();
      const equals = /(?:为|是|等于)$/.test(m[0].replace(raw, '').trim()) ;
      steps.push({
        action: 'assert',
        target: m[1].trim(),
        assert: {
          type: 'text',
          expected: unquote(raw),
          match: equals ? 'equals' : 'contains',
        },
      });
      continue;
    }

    // 断言 地址 / url 包含 xxx
    m = line.match(/^(?:断言|确认|检查|校验|assert)\s*(?:页面)?\s*(?:地址|url|URL)\s*(?:包含|为|是)?\s*(.*)$/);
    if (m) {
      steps.push({
        action: 'assert',
        assert: { type: 'url', expected: unquote(m[1] || ''), match: 'contains' },
      });
      continue;
    }

    // 断言 出现下载 / 下载文件
    if (/^(?:断言|确认|检查|校验|assert)\s*(?:出现|触发)?\s*(?:文件)?下载/i.test(line)) {
      steps.push({ action: 'download' });
      continue;
    }

    // 下载 / 导出 [目标]
    m = line.match(/^(?:下载|导出|download)\s*(.*)$/i);
    if (m) {
      const target = unquote(m[1] || '');
      steps.push(target ? { action: 'download', target } : { action: 'download' });
      continue;
    }

    // 等待 500 毫秒 / 2 秒
    m = line.match(/^(?:等待|暂停|wait)\s*(\d+)\s*(ms|毫秒|s|秒)?$/i);
    if (m) {
      const n = Number(m[1]);
      // 只有裸的「秒 / s」才乘 1000，「毫秒 / ms」和无单位都按毫秒
      const ms = /^(?:s|秒)$/i.test(m[2] || '') ? n * 1000 : n;
      steps.push({ action: 'wait', ms });
      continue;
    }

    // 光标 / 按键
    m = line.match(/^(?:按键|按|press)\s*(.+)$/i);
    if (m) {
      steps.push({ action: 'press', key: unquote(m[1]) });
      continue;
    }

    // 点击 / 单击 / 点
    m = line.match(/^(?:点击|单击|点开|点|click|tap)\s*(.+)$/i);
    if (m) {
      // 保留完整描述（含「」和方位词），交给定位层去拆候选，信息不丢
      steps.push({ action: 'click', target: m[1].trim() });
      continue;
    }

    // 悬停
    m = line.match(/^(?:悬停|鼠标移到|hover)\s*(.+)$/i);
    if (m) {
      steps.push({ action: 'hover', target: unquote(m[1]) });
      continue;
    }

    unparsed.push(line);
  }

  return { steps, unparsed };
}

const SYSTEM_PROMPT = `你是自动化测试用例编译器。把用户的中文测试用例拆成结构化步骤。

只输出 JSON，格式：
{"steps":[{"action":"goto","url":"..."},
{"action":"click","target":"左侧菜单的「调优地图」"},
{"action":"input","target":"搜索框","value":"华为"},
{"action":"assert","target":"复核表导出按钮","assert":{"type":"visible"}},
{"action":"assert","target":"table","assert":{"type":"text","expected":"已导出","match":"contains"}},
{"action":"download","target":"导出"}]}

action 只能是：goto / click / input / press / wait / assert / download / hover / select。
assert.type 只能是：visible / hidden / text / url / value / count / download。
target 用页面上能看到的自然语言描述，原样保留用户措辞，不要自己编元素。
不要输出解释、不要 Markdown 代码块。`;

async function compileByLlm(text, { baseUrl } = {}) {
  const endpoint = `${LLM_BASE_URL.replace(/\/$/, '')}/chat/completions`;
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${LLM_API_KEY}`,
    },
    body: JSON.stringify({
      model: LLM_MODEL,
      temperature: 0,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        {
          role: 'user',
          content: `${baseUrl ? `站点地址：${baseUrl}\n\n` : ''}用例：\n${text}`,
        },
      ],
    }),
  });

  if (!res.ok) {
    throw new Error(`LLM 返回 ${res.status}：${(await res.text()).slice(0, 300)}`);
  }

  const data = await res.json();
  const content = data?.choices?.[0]?.message?.content || '';
  const jsonText = content.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const parsed = JSON.parse(jsonText);
  if (!Array.isArray(parsed?.steps)) throw new Error('LLM 输出缺少 steps 数组');
  return parsed.steps;
}

/**
 * 对外入口。
 * 返回 { steps, unparsed, provider, warnings }
 */
export async function compileCase({ text, baseUrl } = {}) {
  const warnings = [];
  const source = String(text || '').trim();

  if (!source) {
    return { steps: [], unparsed: [], provider: 'none', warnings: ['用例内容为空'] };
  }

  if (llmEnabled()) {
    try {
      const steps = await compileByLlm(source, { baseUrl });
      return { steps, unparsed: [], provider: `llm:${LLM_MODEL}`, warnings };
    } catch (err) {
      warnings.push(`LLM 编译失败，已回退到规则解析：${err.message}`);
    }
  }

  const { steps, unparsed } = compileByRules(source);
  if (unparsed.length) {
    warnings.push(`有 ${unparsed.length} 行无法自动解析，请手动补充`);
  }
  return { steps, unparsed, provider: 'rules', warnings };
}
