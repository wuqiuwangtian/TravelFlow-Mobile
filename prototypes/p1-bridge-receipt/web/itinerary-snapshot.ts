interface ItineraryActivity {
  id: string;
  title: string;
  kind: string;
  is_planning_origin: boolean;
  start_time: string | null;
  start_day_offset: number;
  duration_minutes: number | null;
  time_is_suggested: boolean;
  place_name: string;
  city: string;
  address_hint: string;
  place: { name: string; city: string; district: string; address: string } | null;
  place_status: string;
  notes: string;
}

export interface ItinerarySnapshot {
  snapshot_sha256: string;
  revision_id: string;
  travel_title: string;
  branch_title: string;
  days: Array<{ day: number; date: string | null; title: string; activities: ItineraryActivity[] }>;
  summary: { total_activity_count: number; included_activity_count: number; excluded_activity_count: number };
  coverage: {
    omitted_day_fields: string[];
    omitted_activity_fields: string[];
    excluded_activities: Array<{ day: number }>;
  };
}

const kinds: Record<string, string> = {
  attraction: "景点", station: "车站", hotel: "住宿", meal: "餐饮", free_time: "自由活动", transport: "交通", other: "其他",
};

function element(tag: string, className: string, text = "") {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

function activityRow(activity: ItineraryActivity) {
  const li = element("li", "trip-item");
  li.dataset.activityId = activity.id;
  const title = element("strong", "itinerary-title", activity.title);
  const when = element("div", "itinerary-when");
  when.append(element("span", "itinerary-time", activity.start_time ?? ""));
  if (activity.start_day_offset) when.append(element("span", "itinerary-offset", `+${activity.start_day_offset} 天`));
  if (activity.start_time && activity.time_is_suggested) when.append(element("span", "trip-meta", "建议时间"));
  if (activity.duration_minutes !== null) when.append(element("span", "itinerary-duration", `时长 ${activity.duration_minutes} 分钟`));
  const where = element("div", "itinerary-where");
  const name = activity.place?.name || activity.place_name;
  where.append(element("span", "itinerary-place", name));
  const address = [activity.place?.city || activity.city, activity.place?.district,
    activity.place?.address || activity.address_hint].filter(Boolean).join(" ");
  if (address) where.append(element("span", "trip-meta", address));
  const info = [kinds[activity.kind], activity.is_planning_origin ? "规划起点" : "",
    activity.place ? "已匹配地点" : ""].filter(Boolean).join(" · ");
  li.append(title, element("div", "trip-meta", info), when, where);
  if (activity.notes) li.append(element("p", "itinerary-notes", activity.notes));
  return li;
}

export function renderItinerary(snapshot: ItinerarySnapshot, container: HTMLElement, summary: HTMLElement, coverage: HTMLElement) {
  const counts = snapshot.summary;
  summary.textContent = `${snapshot.travel_title} · ${snapshot.branch_title} · ${snapshot.days.length} 天 · 已显示 ${counts.included_activity_count} 项活动 · 桌面版本 ${snapshot.revision_id}`;
  const notices: string[] = [];
  if (counts.excluded_activity_count)
    notices.push(`部分活动未显示：共 ${counts.total_activity_count} 项，${counts.excluded_activity_count} 项未纳入`);
  const omitted = [...snapshot.coverage.omitted_day_fields, ...snapshot.coverage.omitted_activity_fields];
  if (omitted.length) notices.push("快照省略字段：" + omitted.join("、"));
  coverage.textContent = notices.join("。");
  const days = document.createDocumentFragment();
  if (!snapshot.days.length) days.append(element("p", "tf-empty", "当前行程没有已安排的天数"));
  for (const day of snapshot.days) {
    const section = document.createElement("section");
    section.dataset.day = String(day.day);
    section.append(element("h3", "itinerary-day-title", `第 ${day.day} 天${day.title ? " · " + day.title : ""}`),
      element("span", "itinerary-date", day.date ?? ""));
    if (day.activities.length) {
      const list = element("ol", "trip-list");
      for (const activity of day.activities) list.append(activityRow(activity));
      section.append(list);
    } else {
      const excluded = snapshot.coverage.excluded_activities.some(item => item.day === day.day);
      section.append(element("p", "trip-meta", excluded ? "本日没有可显示的活动" : "本日暂无活动"));
    }
    days.append(section);
  }
  container.replaceChildren(days);
}
