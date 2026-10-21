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
      description: '状态：unresolved 未解决，legacy 遗留，latent 潜在。',
    },
    where: { type: 'string', description: '位置，尽量写成 相对路径:行号。' },
    detail: { type: 'string', description: '现象、原因和影响。' },
    fix: { type: 'string', description: '建议的修复方式。' },
  },
  required: ['title', 'severity', 'status'],
}

const DESCRIPTION = [
  '把项目中未解决、遗留或潜在的问题登记到右侧栏的「问题清单」。',
  '只要本轮确实发现了这类问题就调用一次，items 只放本轮新增的条目，按重要程度排列；没有则不要调用。',
  '登记后问题已经显示在清单中，你不需要在回复里重复罗列，也不要再次提及。',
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
              description: '本轮新增的问题条目。',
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
