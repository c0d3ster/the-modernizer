import type { ImageGalleryBlock as ImageGalleryBlockData } from '@modernizer/schema'
import Image from 'next/image'
import { cn } from '../lib/cn'
import { gridColumns } from '../lib/grid'
import { skipOptimization } from '../lib/image'
import { container, section } from '../styles/tokens'

interface ImageGalleryBlockProps {
  block: ImageGalleryBlockData
}

type GalleryImage = ImageGalleryBlockData['images'][number]

const Photo = ({ image, className }: { image: GalleryImage; className?: string }): React.ReactElement => (
  <figure className={cn('overflow-hidden rounded-xl', className)}>
    <div className="relative aspect-video w-full">
      <Image
        src={image.url}
        alt={image.alt ?? ''}
        fill
        sizes="(min-width: 1024px) 33vw, (min-width: 640px) 50vw, 100vw"
        unoptimized={skipOptimization(image.url)}
        className="object-cover transition-transform hover:scale-105"
      />
    </div>
    {image.caption && <figcaption className="mt-2 text-center text-sm text-muted-foreground">{image.caption}</figcaption>}
  </figure>
)

export const ImageGalleryBlock = ({ block }: ImageGalleryBlockProps): React.ReactElement => {
  const { heading, images } = block
  const groups = [...new Set(images.flatMap(({ group }) => (group === undefined ? [] : [group])))]
  const loose = images.filter(({ group }) => group === undefined)

  return (
    <section className={cn(section)}>
      <div className={container}>
        {heading && (
          <h2 className="mb-10 text-3xl font-bold tracking-tight text-primary lg:text-4xl">{heading}</h2>
        )}
        <div className="flex flex-col gap-10">
          {/* One scrolling row per project; tabIndex lets the keyboard scroll it */}
          {groups.map((group, i) => (
            <div key={group} role="region" aria-label={`Photo set ${i + 1} of ${groups.length}`} tabIndex={0} className="flex snap-x gap-4 overflow-x-auto pb-3">
              {images
                .filter((image) => image.group === group)
                .map((image) => (
                  <Photo key={image.url} image={image} className="w-[85%] shrink-0 snap-start sm:w-[45%] lg:w-[31%]" />
                ))}
            </div>
          ))}
          {loose.length > 0 && (
            <div className={cn('grid gap-4', gridColumns(loose.length))}>
              {loose.map((image, i) => (
                <Photo key={i} image={image} />
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  )
}
