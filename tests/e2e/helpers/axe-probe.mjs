// @ts-check
import AxeBuilder from '@axe-core/playwright'

export async function runAxeProbe(page, { include, tags, disableRules = [] } = {}) {
  const probe = new AxeBuilder({ page })
  if (include) probe.include(include)
  probe.withTags(tags || ['wcag2a', 'wcag2aa', 'best-practice'])
  for (const rule of disableRules) probe.disableRules(rule)
  const { violations } = await probe.analyze()
  return {
    violationCount: violations.length,
    violations,
    summary: violations.map((v) => ({
      id: v.id,
      impact: v.impact,
      targets: v.nodes.map((n) => n.target).flat(),
      help: v.help,
    })),
  }
}
