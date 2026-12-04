import { getProjectColor } from './calendarDomain'

export function CalendarBoard({ weekdayHeaders, weeks, getWeekSegments, deleteMode, onProjectClick }) {
  return (
    <section className="calendar-board">
      <div className="weekday-row">
        {weekdayHeaders.map((header) => <div className="weekday" key={header}>{header}</div>)}
      </div>
      {weeks.map((week, weekIndex) => {
        const segments = getWeekSegments(week)
        const laneCount = Math.max(1, segments.reduce((maxLane, segment) => Math.max(maxLane, segment.lane + 1), 0))
        return (
          <div className="week-block" key={`week-${weekIndex}`}>
            <div className="week-days">
              {week.map((day) => (
                <article className={`day-cell ${day.inCurrentMonth ? '' : 'muted'}`} key={day.key}>
                  <div className="day-number">{day.date.getDate()}</div>
                </article>
              ))}
            </div>
            <div className="week-lines" style={{ height: `${laneCount * 28 + 4}px` }}>
              {segments.map((segment) => {
                const color = getProjectColor(segment.project.id)
                return (
                  <button
                    type="button"
                    key={`${segment.project.id}-${weekIndex}`}
                    className={`project-line ${segment.continuedFromPrev ? 'continued-left' : 'start'} ${segment.continuedToNext ? 'continued-right' : 'end'} ${deleteMode ? 'delete-mode' : ''}`}
                    style={{
                      left: `calc(${segment.startIndex} * (100% / 7) + 6px)`,
                      width: `calc(${segment.span} * (100% / 7) - 12px)`,
                      top: `${segment.lane * 28 + 2}px`,
                      '--block-bg': color.bg,
                      '--block-fg': color.fg,
                      '--block-border': color.border,
                    }}
                    title={deleteMode ? `${segment.project.name}（点击删除）` : segment.project.name}
                    onClick={() => onProjectClick(segment.project)}
                  >
                    <span>{segment.project.name}</span>
                  </button>
                )
              })}
            </div>
          </div>
        )
      })}
    </section>
  )
}
