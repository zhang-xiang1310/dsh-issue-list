/** Host half of the issue-list bundle: owns the `report_issues` tool. The Client half renders the panel. */

export const inject = ['tools']

const ITEM_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    title: { type: 'string', description: '一句话说明问题。' },
    severity: {
      type: 'string',
      enum: ['high', 'medium', 'low'],
      description: '严重程度：high 严重，medium 一般，low 轻微。',
    },
    status: {
      type: 'string',
      enum: ['unresolved', 'legacy', 'latent'],
      description:
        '状态：unresolved 未修复（发现了问题但这次没改），legacy 历史遗留（之前就存在、这次没处理），latent 潜在风险（目前没暴露，但可能出问题）。',
    },
    where: { type: 'string', description: '位置，尽量写成 相对路径:行号。' },
    detail: { type: 'string', description: '现象、原因和影响。' },
    fix: { type: 'string', description: '建议的修复方式；暂时没有想法可以省略。' },
  },
  required: ['title', 'severity', 'status'],
}

const DESCRIPTION = [
  '把「发现但还没有修复的问题」登记到右侧栏的「问题清单」，供用户随时查看。',
  '判断标准只有一条：你发现了问题，但这次没有把它改好。包括任务推进中遇到的阻碍、卡住后绕过去的点、发现了却决定暂不修改的、改不动的、需要用户确认的、之前就存在一直没处理的、以及目前只是隐患的。',
  '每轮结束前自查一次：有这类问题就调用本工具，items 放本轮新增的全部条目，按重要程度排列；没有就什么都不要调用。',
  '已经修复的问题不要记录。登记后问题已经显示在清单中，你不需要在回复里重复罗列，也不要再次提及。',
].join('')

export function apply(ctx) {
  ctx.effect(
    () =>
      ctx.tools.register({
        name: 'report_issues',
        description: DESCRIPTION,
        parameters: {
          type: 'object',
          additionalProperties: false,
          properties: {
            items: {
              type: 'array',
              description: '本轮新增的问题条目；已修复的不要放。',
              items: ITEM_SCHEMA,
            },
          },
          required: ['items'],
        },
        output: {
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: { recorded: { type: 'integer' } },
            required: ['recorded'],
          },
          render: () => [{ type: 'text', text: '已记录' }],
        },
        async execute(args) {
          const items = args !== null && typeof args === 'object' && Array.isArray(args.items) ? args.items : []
          return { recorded: items.length }
        },
      }),
    'issue-list: report_issues',
  )
}
