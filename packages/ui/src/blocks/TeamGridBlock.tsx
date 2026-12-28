import type { TeamGridBlock as TeamGridBlockData } from '@modernizer/schema'
import Image from 'next/image'
import { Avatar, AvatarImage, AvatarFallback } from '../shadcn/avatar'
import { cn } from '../lib/cn'
import { skipOptimization } from '../lib/image'
import { initials } from '../lib/initials'
import { container, section } from '../styles/tokens'

type Member = TeamGridBlockData['members'][number]

interface TeamGridBlockProps {
  block: TeamGridBlockData
}

/** One person is a story, not a grid: a large portrait beside their bio. */
const SingleMember = ({ member }: { member: Member }): React.ReactElement => (
  <div className={cn('mx-auto grid items-center gap-10', member.photoUrl ? 'max-w-5xl md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] lg:gap-16' : 'max-w-3xl')}>
    {member.photoUrl && (
      <div className="relative mx-auto aspect-[3/4] w-full max-w-sm overflow-hidden rounded-xl bg-muted shadow-lg">
        <Image src={member.photoUrl} alt={member.name} fill sizes="(min-width: 768px) 384px, 100vw" unoptimized={skipOptimization(member.photoUrl)} className="object-cover object-top" />
      </div>
    )}
    <div>
      <h3 className="text-2xl font-bold">{member.name}</h3>
      {member.role && <p className="mt-1 text-primary">{member.role}</p>}
      {member.bio && <p className="mt-4 text-lg leading-relaxed text-muted-foreground">{member.bio}</p>}
    </div>
  </div>
)

export const TeamGridBlock = ({ block }: TeamGridBlockProps): React.ReactElement => {
  const { heading, members } = block
  const [first] = members
  const single = members.length === 1 && first?.bio ? first : undefined
  // The person's name is already the title beside their photo
  const title = single && heading === single.name ? undefined : heading

  return (
    <section className={cn(section, 'bg-muted/40')}>
      <div className={container}>
        {title && (
          <h2 className="mb-12 text-center text-3xl font-bold tracking-tight text-primary lg:text-4xl">{title}</h2>
        )}
        {single ? <SingleMember member={single} /> : (
          <div className="grid gap-8 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {members.map((member, i) => (
              <div key={i} className="flex flex-col items-center text-center">
                <Avatar className="mb-4 h-24 w-24">
                  {member.photoUrl && <AvatarImage src={member.photoUrl} alt={member.name} className="object-cover object-top" />}
                  <AvatarFallback className="bg-primary text-primary-foreground text-lg">{initials(member.name)}</AvatarFallback>
                </Avatar>
                <h3 className="font-semibold">{member.name}</h3>
                {member.role && <p className="text-sm text-primary">{member.role}</p>}
                {member.bio && <p className="mt-2 text-sm text-muted-foreground">{member.bio}</p>}
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  )
}
