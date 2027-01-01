import { useEffect, useState, type ReactNode } from 'react'

export function Countdown({ from }: { from: number }): ReactNode {
  const [left, setLeft] = useState(from)
  useEffect(() => {
    const timer = setInterval(() => setLeft((n) => Math.max(1, n - 1)), 1000)
    return () => clearInterval(timer)
  }, [])
  return (
    <div className="grid h-full place-items-center">
      <div className="grid size-56 place-items-center rounded-full bg-night/85 text-snow">
        <span key={left} className="animate-[count_1s_ease-out_both] text-[8rem] leading-none font-bold tabular-nums">{left}</span>
      </div>
    </div>
  )
}
