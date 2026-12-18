/**
 * 第一步「配置 AI Key」用的模型供应商预设。
 *
 * 数据来自 Midscene 官方模型配置文档（1.19.1）：每项给出
 * MIDSCENE_MODEL_MODEL_NAME / FAMILY / BASE_URL，前端选中后自动回填，用户只需填 API Key。
 * 用户仍可在界面上修改 Base URL / 模型名 / family（比如切换到 OpenRouter 或私有网关）。
 */
export const MODEL_PROVIDERS = [
  {
    id: 'doubao-seed',
    name: '豆包 Seed 系列',
    label: 'Doubao-Seed-2.1 Turbo',
    model: 'doubao-seed-2-1-turbo-260628',
    family: 'doubao-seed',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    keyHint: '火山引擎方舟控制台 console.volcengine.com/ark',
  },
  {
    id: 'qwen3',
    name: '千问 Qwen 系列',
    label: 'Qwen3.7 Plus',
    model: 'qwen3.7-plus',
    family: 'qwen3',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    keyHint: '阿里云百炼控制台（API Key、Base URL、模型需属于同一地域）',
  },
  {
    id: 'deepseek',
    name: '深度求索 DeepSeek 系列',
    label: 'DeepSeek V4.1 Flash',
    model: 'deepseek-flash',
    family: 'deepseek',
    baseUrl: 'https://api.deepseek.com',
    keyHint: 'platform.deepseek.com（V4-Pro 不支持视觉输入，不能用于定位）',
  },
  {
    id: 'gemini',
    name: 'Google Gemini 系列',
    label: 'Gemini 3.5 Flash',
    model: 'gemini-3.5-flash',
    family: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
    keyHint: 'Google AI Studio aistudio.google.com/apikey',
  },
  {
    id: 'gpt-6',
    name: 'OpenAI GPT 系列',
    label: 'GPT-6 Sol',
    model: 'gpt-6-sol',
    family: 'gpt-6',
    baseUrl: 'https://api.openai.com/v1',
    keyHint: 'platform.openai.com（Base URL 可换成兼容端点）',
  },
  {
    id: 'kimi3',
    name: '月之暗面 Kimi 系列',
    label: 'Kimi K3',
    model: 'kimi-k3',
    family: 'kimi3',
    baseUrl: 'https://api.moonshot.cn/v1',
    keyHint: 'platform.kimi.com（kimi-k2.6 请把 family 改为 kimi）',
  },
  {
    id: 'xiaomi-mimo',
    name: '小米 MiMo 系列',
    label: 'MiMo V2.6 Flash',
    model: 'mimo-v2.6-flash',
    family: 'xiaomi-mimo',
    baseUrl: 'https://api.xiaomimimo.com/v1',
    keyHint: 'platform.xiaomimimo.com',
  },
  {
    id: 'glm-v',
    name: '智谱 GLM-V 系列',
    label: 'GLM-5V-Turbo',
    model: 'glm-5v-turbo',
    family: 'glm-v',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    keyHint: 'BigModel 控制台 bigmodel.cn（国际版改用 https://api.z.ai/api/paas/v4）',
  },
  {
    id: 'step',
    name: '阶跃星辰 StepFun',
    label: 'Step 3.7 Flash',
    model: 'step-3.7-flash',
    family: 'step',
    baseUrl: 'https://api.stepfun.com/v1',
    keyHint: 'platform.stepfun.com',
  },
  {
    id: 'ant-ling',
    name: '蚂蚁百灵 Ant Ling',
    label: 'Ling-3.2-flash',
    model: 'Ling-3.2-flash',
    family: 'ant-ling',
    baseUrl: 'https://api.ant-ling.com/v1',
    keyHint: 'developer.ant-ling.com',
  },
  {
    id: 'tencent-hy',
    name: '腾讯混元 Tencent HY',
    label: 'Hy4',
    model: 'hy4',
    family: 'tencent-hy',
    baseUrl: 'https://tokenhub.tencentmaas.com/v1',
    keyHint: '腾讯云 TokenHub 控制台',
  },
  {
    id: 'jev',
    name: 'Jev（实验性）',
    label: 'Jev 1.14.0',
    model: 'jev-1.14.0',
    family: 'jev',
    baseUrl: 'https://api.typesafe.ai/v1',
    keyHint: 'console.typesafe.ai',
    experimental: true,
    note: 'Jev 使用单独的 System One 协议，需分别配置 PLANNING / LOCATE / INSIGHT 模型，暂未做一键配置，建议优先选其他模型。',
  },
];

export function findProvider(id) {
  return MODEL_PROVIDERS.find((p) => p.id === id) || null;
}
