import { PATTERN_RULES, PROBLEM_RULES } from './rubric.js'
import type { VerticalProfile } from './verticals.js'

// Problems worth naming to a generator: the ones that cost real points on the bench. Smaller design
// choices are left to the vertical's own guidance.
const GENERATOR_PROBLEM_MIN_POINTS = 6

// A profile line that names the main action follows the action this site can really fulfil
const withAction = (line: string, action: string | null): string | null => {
  if (!action) return /\{action\}/.test(line) ? null : line.replace('{heroAction}', '')
  return line.replaceAll('{action}', `"${action}"`).replace('{heroAction}', `, and one "${action}" button`)
}

const withActions = (lines: readonly string[], action: string | null): string[] => lines.flatMap((l) => withAction(l, action) ?? [])

const bullets = (items: readonly string[]): string => items.map((i) => `- ${i}`).join('\n')

/**
 * Markdown design direction for a generator prompt: the vertical's character and conventions, then
 * the rubric's good patterns and costly problems. Deterministic for a given profile, so it caches.
 * `mainAction` is the action this site can really fulfil (see resolvePrimaryAction).
 */
export const designDirection = (profile: VerticalProfile, mainAction: string | null = profile.primaryAction.label): string => {
  const { theme, hero } = profile
  const problems = PROBLEM_RULES.filter((r) => (r.scoring.type === 'fixed' ? r.scoring.points : r.scoring.max) >= GENERATOR_PROBLEM_MIN_POINTS)

  return `## Design Direction (${profile.label})
Learned from hand-rated local sites in this vertical: follow it so the site has the character of the business, not a generic template. It describes the vertical, not this business: show a credential, offer, promise or action it names only when this site's content has it.

${profile.character}

### Look
- Headings: ${theme.headingFont.family}${theme.headingTransform === 'uppercase' ? ', uppercase' : ''}; body: ${theme.bodyFont.family}. Both are already loaded in the root layout as \`font-heading\` and \`font-sans\`.
- Neutrals are already set in the theme for this vertical (background ${theme.background}, cards ${theme.card}); the brand color is the primary. ${theme.buttonRadius === '9999px' ? 'Buttons are pill-shaped.' : 'Buttons have small, crisp corners.'}
- Hero: ${withAction(hero.guidance, mainAction) ?? ''}
- Imagery: ${profile.imagery}
- Tone of the copy: ${profile.tone}

### Structure
- ${mainAction ? `Main action everywhere: "${mainAction}"` : 'No main action button: the site has nothing for one to link to'}${profile.headerPhone ? ', with the phone number as a tap-to-call button in the header' : ''}. One header bar, sticky, full width.
- Home page, in this order:
${withActions(profile.homeSections, mainAction).map((s, i) => `  ${i + 1}. ${s}`).join('\n')}
- Trust signals to surface, only where the content states them (never invent a rating, count or year):
${profile.trustSignals.map((s) => `  - ${s}`).join('\n')}

### What the best sites in this vertical do
${bullets([...withActions(profile.aimFor, mainAction), ...PATTERN_RULES.map((r) => r.rule)])}

### What cost sites the most points (never do these)
${bullets([...profile.avoid, ...problems.map((r) => r.rule)])}`
}
