// Merges copies of the same event that come from different calendars. Nothing is deleted on the phone.
const normalise = (title) => title.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();

function isCopy(cluster, event) {
  if (cluster.begin !== event.begin) return false;
  if (cluster.kind || event.kind) return false; // the user's own tasks and reminders stay separate
  // Same iCalendar UID at the same start: the same event (the start separates recurrences).
  if (event.uid && cluster.uids.has(event.uid)) return true;
  // Otherwise require identical title and times, from a different calendar.
  const title = normalise(event.title);
  return (
    title !== '' &&
    title === normalise(cluster.title) &&
    cluster.end === event.end &&
    cluster.allDay === event.allDay &&
    !cluster.calendarIds.has(event.calendarId)
  );
}

function mergeEvents(events) {
  const byStart = new Map();
  for (const event of events) {
    const clusters = byStart.get(event.begin) ?? [];
    byStart.set(event.begin, clusters);
    let cluster = clusters.find((c) => isCopy(c, event));
    if (!cluster) {
      cluster = { ...event, uids: new Set(), calendarIds: new Set() };
      clusters.push(cluster);
    }
    if (event.uid) cluster.uids.add(event.uid);
    cluster.calendarIds.add(event.calendarId);
    cluster.location ||= event.location;
  }
  return [...byStart.values()]
    .flat()
    .sort((a, b) => a.begin - b.begin)
    .map(({ uids, calendarId, uid, calendarIds, ...rest }) => ({ ...rest, calendarIds: [...calendarIds] }));
}

module.exports = { mergeEvents };
