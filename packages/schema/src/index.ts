export type {
  HeroBlock,
  TextSectionBlock,
  FeatureGridBlock,
  TestimonialBlock,
  TeamGridBlock,
  CTABlock,
  ContactInfoBlock,
  FAQBlock,
  StatsBlock,
  ImageGalleryBlock,
  PricingTableBlock,
  LogoCloudBlock,
  EmbedBlock,
  MenuBlock,
  GenericSectionBlock,
  ContentBlock,
} from './blocks.js'

export { PLATFORM_CHROME_SELECTOR, compactHtml, decodeEntities, htmlToText } from './page-html.js'
export { imageKey, isGraphicUrl } from './image-url.js'
export { rootedSchema } from './rooted-schema.js'

export { PageArchetype } from './page.js'
export type { PageSchema } from './page.js'

export type {
  NavItem,
  BrandColors,
  BrandOptions,
  BrandPair,
  SiteFooterInfo,
  SiteContact,
  SiteImage,
  SiteImageKind,
  SiteGeneratorPreferences,
  SiteSchema,
  SkippedItem,
} from './site.js'

export type { FetchMethod, CrawlResult, CrawlOptions } from './crawl.js'

export {
  heroBlockSchema,
  textSectionBlockSchema,
  featureGridBlockSchema,
  testimonialBlockSchema,
  teamGridBlockSchema,
  ctaBlockSchema,
  contactInfoBlockSchema,
  faqBlockSchema,
  statsBlockSchema,
  imageGalleryBlockSchema,
  pricingTableBlockSchema,
  logoCloudBlockSchema,
  embedBlockSchema,
  menuBlockSchema,
  genericSectionBlockSchema,
  contentBlockSchema,
  pageArchetypeSchema,
  pageSchemaSchema,
  brandColorsSchema,
  navItemSchema,
  siteFooterInfoSchema,
  siteContactSchema,
  siteImageSchema,
  siteGeneratorPreferencesSchema,
  siteSchemaSchema,
  skippedItemSchema,
} from './validation.js'

export {
  CANDIDATE_SCORE_COLUMNS,
  candidateScoreSchema,
  CSV_LIST_SEPARATOR,
  parseCandidatesCsv,
  parseCsvRecords,
  COMPOSITE_WEIGHTS,
  MAYBE_THRESHOLD,
  PITCH_THRESHOLD,
} from './candidate-score.js'
export type { CandidateScore, CompositeSignal } from './candidate-score.js'

export {
  COVERAGE_KINDS,
  PROJECT_FEATURE_LABELS,
  PROJECT_FEATURE_VALUES,
  SCREENSHOT_POSITIONS,
  VIEWPORT_NAMES,
  coverageItemSchema,
  coverageNoteSchema,
  detectedProjectFeatureSchema,
  pageCtaSchema,
  headerBandSchema,
  pageFeaturesSchema,
  pageSeoSchema,
  projectFeatureValueSchema,
  screenshotSchema,
  siteInspectionSchema,
  viewInspectionSchema,
  viewportNameSchema,
} from './inspection.js'
export type {
  CoverageItem,
  CoverageKind,
  CoverageNote,
  DetectedProjectFeature,
  HeaderBand,
  PageCta,
  PageFeatures,
  ProjectFeatureValue,
  Screenshot,
  SiteInspection,
  ViewInspection,
  ViewportName,
} from './inspection.js'

export {
  PITCH_VALUES,
  VISUAL_ISSUES,
  deductionSchema,
  findingCheckSchema,
  pitchSchema,
  visualFindingSchema,
  visualIssueSchema,
  visualScoreModelSchema,
  visualScoreSchema,
} from './visual-score.js'
export type { FindingCheck, Pitch, VisualFinding, VisualIssue, VisualScore, VisualScoreModelOutput } from './visual-score.js'

export {
  DISCOVERY_RUN_EXPORT_VERSION,
  LEAD_KINDS,
  discoveryRunExportSchema,
  leadSchema,
  leadSignalsSchema,
  runCoverageSchema,
  searchAreaSchema,
} from './discovery-run-export.js'
export type {
  DiscoveryRunExport,
  Lead,
  LeadKind,
  LeadSignals,
  RunCoverageExport,
  SearchArea,
} from './discovery-run-export.js'

export {
  LEAD_SITE_CONTENT_LIMITS,
  fitSiteContent,
  leadSiteContentSchema,
  siteContentBytes,
  socialLinkSchema,
} from './lead-site-content.js'
export type { LeadSiteContent, SocialLink } from './lead-site-content.js'

export { VERTICAL_IDS } from './vertical.js'
export { verticalIdSchema } from './validation.js'
export type { VerticalId } from './vertical.js'
