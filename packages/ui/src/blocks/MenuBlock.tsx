import type { MenuBlock as MenuBlockData } from '@modernizer/schema'
import Image from 'next/image'
import { Button } from '../shadcn/button'
import { cn } from '../lib/cn'
import { skipOptimization } from '../lib/image'
import { container, section } from '../styles/tokens'

interface MenuBlockProps {
  block: MenuBlockData
}

type MenuItem = MenuBlockData['categories'][number]['items'][number]

// Index-prefixed so two categories with the same name still get their own anchor
const categoryId = (name: string, index: number): string =>
  `menu-${index + 1}-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`

const OrderButton = ({ url }: { url: string }): React.ReactElement => (
  <Button asChild size="lg">
    <a href={url}>Order online</a>
  </Button>
)

type HeadingTag = 'h2' | 'h3' | 'h4'

const MenuItemRow = ({ item, Heading }: { item: MenuItem; Heading: HeadingTag }): React.ReactElement => (
  <li className="flex gap-4 border-b border-border py-4 last:border-b-0">
    {item.imageUrl && (
      <Image
        src={item.imageUrl}
        alt=""
        width={80}
        height={80}
        unoptimized={skipOptimization(item.imageUrl)}
        className="h-20 w-20 shrink-0 rounded-md object-cover"
      />
    )}
    <div className="min-w-0 flex-1">
      <div className="flex items-baseline justify-between gap-4">
        <Heading className="font-semibold">{item.name}</Heading>
        <span className="shrink-0 font-semibold tabular-nums">{item.price}</span>
      </div>
      {item.description && <p className="mt-1 text-sm text-muted-foreground">{item.description}</p>}
      {item.modifiersNote && <p className="mt-1 text-xs italic text-muted-foreground">{item.modifiersNote}</p>}
    </div>
  </li>
)

/**
 * A restaurant menu: a sticky, swipeable row of category links (anchors, so no client JS),
 * then each category's items. One column on phones, two from tablet up.
 */
export const MenuBlock = ({ block }: MenuBlockProps): React.ReactElement => {
  const { heading, orderUrl, categories } = block
  // One level below the page title (or the block heading), so no level is skipped
  const CategoryHeading: HeadingTag = heading ? 'h3' : 'h2'
  const ItemHeading: HeadingTag = heading ? 'h4' : 'h3'

  return (
    <section className={cn(section, 'pt-8 lg:pt-12')}>
      <div className={container}>
        {(heading || orderUrl) && (
          <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
            {heading && <h2 className="text-3xl font-bold tracking-tight lg:text-4xl">{heading}</h2>}
            {orderUrl && <OrderButton url={orderUrl} />}
          </div>
        )}
        {categories.length > 1 && (
          <nav aria-label="Menu categories" className="sticky top-16 z-10 -mx-4 mb-8 border-b border-border bg-background/95 px-4 backdrop-blur sm:-mx-6 sm:px-6 lg:top-20 lg:-mx-8 lg:px-8">
            <ul className="flex gap-2 overflow-x-auto py-3 [scrollbar-width:none]">
              {categories.map((category, i) => (
                <li key={i} className="shrink-0">
                  <a
                    href={`#${categoryId(category.name, i)}`}
                    className="inline-block rounded-full border border-border px-4 py-1.5 text-sm font-medium transition-colors hover:border-primary hover:text-primary"
                  >
                    {category.name}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
        )}
        <div className="space-y-12">
          {categories.map((category, i) => (
            <div key={i} id={categoryId(category.name, i)} className="scroll-mt-36 lg:scroll-mt-40">
              <CategoryHeading className="text-2xl font-bold">{category.name}</CategoryHeading>
              {category.description && <p className="mt-2 text-muted-foreground">{category.description}</p>}
              <ul className="mt-4 grid gap-x-10 md:grid-cols-2">
                {category.items.map((item, j) => <MenuItemRow key={j} item={item} Heading={ItemHeading} />)}
              </ul>
            </div>
          ))}
        </div>
        {orderUrl && (
          <div className="mt-12 flex justify-center">
            <OrderButton url={orderUrl} />
          </div>
        )}
      </div>
    </section>
  )
}
