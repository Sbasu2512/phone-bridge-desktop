(() => {
  let data: CalendarData | null = null;
  let shown = new Date();
  let selected = new Date();

  const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();

  // All-day events are stored as UTC midnights, with an exclusive end.
  function span(event: CalendarEvent): [Date, Date] {
    const local = (ms: number) => {
      const d = new Date(ms);
      return event.allDay ? new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) : d;
    };
    return [local(event.begin), local(event.allDay ? event.end : Math.max(event.begin, event.end - 1) + 1)];
  }

  function eventsOn(day: Date): CalendarEvent[] {
    const start = new Date(day.getFullYear(), day.getMonth(), day.getDate());
    const next = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1);
    return (data?.events ?? []).filter((e) => {
      const [from, to] = span(e);
      return from < next && (to > start || sameDay(from, start));
    });
  }

  function dot(calendarId: string): HTMLElement {
    const calendar = data?.calendars.find((c) => c.id === calendarId);
    const node = el('i');
    node.className = 'dot';
    node.style.backgroundColor = calendar?.color ?? '#888';
    node.title = calendar ? `${calendar.name} (${calendar.account})` : '';
    return node;
  }

  function eventRow(event: CalendarEvent): HTMLLIElement {
    const time = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const body = el('div');
    body.append(
      ...event.calendarIds.map(dot),
      el('strong', `${event.done ? '✓ ' : ''}${event.title || '(no title)'}`),
      el('p', [event.allDay ? 'All day' : `${time(event.begin)} – ${time(event.end)}`, event.location]
        .filter(Boolean).join(' · ')),
    );
    const li = el('li');
    li.append(body);
    if (event.kind) li.append(...plannerControls(event));
    return li;
  }

  function plannerControls(event: CalendarEvent): HTMLButtonElement[] {
    const act = (button: HTMLButtonElement, work: () => Promise<unknown>) => async () => {
      button.disabled = true;
      $('plannerStatus').textContent = 'Updating phone…';
      try {
        await work();
        $('plannerStatus').textContent = '';
      } catch (err) {
        $('plannerStatus').textContent = errorText(err);
        button.disabled = false;
      }
    };
    const controls: HTMLButtonElement[] = [];
    if (event.kind === 'task') {
      const done = el('button', event.done ? 'Reopen' : 'Done');
      done.onclick = act(done, () => window.planner.done(event.id, !event.done));
      controls.push(done);
    }
    const remove = el('button', 'Delete');
    remove.onclick = act(remove, () => window.planner.remove(event.id));
    controls.push(remove);
    return controls;
  }

  function renderPlannerForm() {
    const form = $<HTMLFormElement>('plannerForm');
    const calendarField = field<HTMLSelectElement>(form, 'calendarId');
    const writable = (data?.calendars ?? []).filter((c) => c.writable);
    const chosen = calendarField.value;
    calendarField.replaceChildren(...writable.map((c) => {
      const option = el('option', `${c.name} · ${c.account}`);
      option.value = c.id;
      return option;
    }));
    if (writable.some((c) => c.id === chosen)) calendarField.value = chosen;
    form.querySelector('button')!.disabled = !data?.canWrite || !writable.length;
    $('plannerTitle').textContent = `Daily planner · ${selected.toLocaleDateString([], { dateStyle: 'medium' })}`;
  }

  $<HTMLFormElement>('plannerForm').onsubmit = async (e) => {
    e.preventDefault();
    const form = e.target as HTMLFormElement;
    const { kind, title, time, calendarId } = Object.fromEntries(new FormData(form)) as Record<string, string>;
    const status = $('plannerStatus');
    if (kind === 'reminder' && !time) return void (status.textContent = 'A reminder needs a time.');
    const [y, m, d] = [selected.getFullYear(), selected.getMonth(), selected.getDate()];
    const [hours, minutes] = (time || '0:0').split(':').map(Number);
    // All-day items are UTC midnights on Android.
    const begin = time ? new Date(y, m, d, hours, minutes).getTime() : Date.UTC(y, m, d);
    const button = e.submitter as HTMLButtonElement;
    button.disabled = true;
    status.textContent = 'Saving to phone…';
    try {
      await window.planner.add({ kind, title, calendarId, begin, allDay: !time });
      field(form, 'title').value = '';
      status.textContent = 'Saved on your phone.';
    } catch (err) {
      status.textContent = errorText(err);
    }
    button.disabled = false;
  };

  function render(): void {
    $('month').textContent = shown.toLocaleDateString([], { month: 'long', year: 'numeric' });
    $('calendarNote').textContent = !data
      ? 'Connect your phone to see its calendar.'
      : data.permission ? '' : 'Allow calendar access in the phone app.';
    $('legend').replaceChildren(...(data?.calendars ?? []).map((c) => {
      const item = el('span');
      item.append(dot(c.id), `${c.name} · ${c.account}`);
      return item;
    }));

    const first = new Date(shown.getFullYear(), shown.getMonth(), 1);
    const cells = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => el('b', d));
    for (let i = 0; i < 42; i++) {
      const day = new Date(first.getFullYear(), first.getMonth(), 1 - first.getDay() + i);
      const cell = el('button', String(day.getDate()));
      cell.setAttribute('aria-label', day.toDateString());
      cell.setAttribute('aria-pressed', String(sameDay(day, selected)));
      cell.classList.toggle('outside', day.getMonth() !== shown.getMonth());
      cell.classList.toggle('selected', sameDay(day, selected));
      cell.classList.toggle('today', sameDay(day, new Date()));
      const dots = el('span');
      dots.append(...eventsOn(day).slice(0, 4).map((e) => dot(e.calendarIds[0])));
      cell.append(dots);
      cell.onclick = () => { selected = day; render(); };
      cells.push(cell);
    }
    $('grid').replaceChildren(...cells);
    $('dayEvents').replaceChildren(...eventsOn(selected).map(eventRow));
    renderPlannerForm();
  }

  const move = (by: number) => () => {
    shown = new Date(shown.getFullYear(), shown.getMonth() + by, 1);
    render();
  };
  $('prevMonth').onclick = move(-1);
  $('nextMonth').onclick = move(1);

  const update = (next: CalendarData | null) => { data = next; render(); };
  window.bridge.onCalendar(update);
  window.bridge.getCalendar().then(update);
})();
