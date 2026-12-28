import type { FeatureGridBlock as FeatureGridBlockData } from '@modernizer/schema'
import { Card, CardHeader, CardTitle, CardDescription } from '../shadcn/card'
import Image from 'next/image'
import { cn } from '../lib/cn'
import { gridColumns } from '../lib/grid'
import { skipOptimization } from '../lib/image'
import { container, section } from '../styles/tokens'

interface FeatureGridBlockProps {
  block: FeatureGridBlockData
}

export const FeatureGridBlock = ({ block }: FeatureGridBlockProps): React.ReactElement => {
  const { heading, features, numbered } = block

  return (
    <section className={cn(section, 'bg-muted/40')}>
      <div className={container}>
        {heading && (
          <h2 className="mb-12 text-center text-3xl font-bold tracking-tight text-primary lg:text-4xl">{heading}</h2>
        )}
        <div className={cn('grid gap-6', gridColumns(features.length))}>
          {features.map((feature, i) => (
            <Card key={i} className={cn('relative overflow-hidden', !feature.imageUrl && 'border-t-2 border-t-primary', feature.url && 'transition-shadow hover:shadow-lg')}>
              {feature.imageUrl && (
                <div className="relative aspect-[3/2] w-full bg-muted">
                  <Image
                    src={feature.imageUrl}
                    alt=""
                    fill
                    sizes="(min-width: 1024px) 33vw, (min-width: 640px) 50vw, 100vw"
                    unoptimized={skipOptimization(feature.imageUrl)}
                    className={feature.isGraphic ? 'object-contain' : 'object-cover'}
                  />
                </div>
              )}
              <CardHeader>
                {feature.iconUrl && (
                  <Image src={feature.iconUrl} alt="" width={32} height={32} unoptimized={skipOptimization(feature.iconUrl)} className="mb-2 h-8 w-8 object-contain" aria-hidden="true" />
                )}
                {numbered && <p className="text-sm font-bold uppercase tracking-wide text-primary">Step {i + 1}</p>}
                {feature.title && (
                  <CardTitle className="leading-snug">
                    {/* The link's box covers the card, so all of it can be clicked */}
                    {feature.url ? <a href={feature.url} className="after:absolute after:inset-0">{feature.title} <span aria-hidden="true">&rarr;</span></a> : feature.title}
                  </CardTitle>
                )}
                {feature.description && <CardDescription className={cn(!feature.title && 'text-base text-foreground')}>{feature.description}</CardDescription>}
              </CardHeader>
            </Card>
          ))}
        </div>
      </div>
    </section>
  )
}
