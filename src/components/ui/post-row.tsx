import Link from 'next/link'

interface PostRowProps {
    title: string
    href: string
}

export function PostRow({ title, href }: PostRowProps) {
    return (
        <Link href={href} prefetch={true} className="block">
            <div className="group flex items-center gap-2 leading-[1.6]">
                <span className="text-xl font-medium text-[var(--text-primary)] group-hover:underline">
                    {title}
                </span>
            </div>
        </Link>
    )
}
