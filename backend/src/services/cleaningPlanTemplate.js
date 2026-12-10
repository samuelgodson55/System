/**
 * The WSC event-day cleaning plan (IFS/WSCCCA/CP/002 v1.0, November 2026) as data, so a site can start from it
 * instead of typing it in. Nothing here is saved by itself: an administrator loads it in the Event Planner,
 * reviews it and saves it for the site (see routes/planner.js). Pure data, no logic.
 *
 * How the plan's wording became data:
 *  - "locations" are the places an event can be using (the plan's "Areas included", Section 2). Ticking them is how
 *    a planner says which spaces are in use.
 *  - every duty post of Appendix A is one post. It is needed when ANY of its locations is in use. A post marked
 *    `share` is one team spread over several locations (Cinema Halls 1-3): its size follows how many of them are used.
 *  - restroom posts carry their attendants as male / female (Appendix B), area posts carry a plain `count`.
 *  - the plan staffs every post on both shifts and gives each zone one manager per shift.
 * Which location switches a post on is the part the plan does not spell out, so it is the first thing to check
 * (and edit under "Event locations") against how the building is really used.
 */

const L = (id, name, note) => ({ id, name, ...(note ? { note } : {}) })
const area = (id, name, count, locations, extra = {}) => ({ id, name, count, locations, ...extra })
const restroom = (id, name, male, female, locations) => ({ id, name, restroom: true, male, female, locations })

export const WSC_CLEANING_PLAN = {
  version: 1,
  name: 'WSC event-day cleaning plan',
  source: 'IFS/WSCCCA/CP/002 · v1.0 (November 2026)',
  shifts: [
    { name: 'Day', start: '07:00', end: '19:00' },
    { name: 'Night', start: '19:00', end: '07:00' },
  ],
  // Teams that are not tied to a place. Shown beside the result and never added to it.
  sharedTeams: [
    { name: 'Roving restock cleaners', perShift: [4, 0], note: 'based at the IFS store' },
    { name: 'Movers', perShift: [10, 6], note: 'set-up, changeovers and furniture' },
  ],
  locations: [
    L('main-bowl', 'Main Bowl', 'stage, backstage and all seating'),
    L('banquet-hall', 'Banquet Hall'),
    L('exhibition-hall-1', 'Exhibition Hall 1'),
    L('exhibition-hall-2', 'Exhibition Hall 2'),
    L('cinema-1', 'Cinema 1'),
    L('cinema-2', 'Cinema 2'),
    L('cinema-3', 'Cinema 3'),
    L('entrance-b', 'Entrance B', 'reception, lobby, ramp, ground to 4th floor'),
    L('entrance-d', 'Entrance D', 'lobby, ramp and 2nd to 4th floor'),
    L('vip-floors', 'VIP Floors', 'VIP ground to 4th floor'),
    L('vip-lounge', 'VIP Lounge', 'VIP bar and lounge'),
    L('rooftop-terrace', 'Rooftop Terrace'),
    L('floor-6', '6th Floor'),
    L('floor-7', '7th Floor'),
    L('journalist-foyer', 'Journalist Foyer'),
    L('actors-changing-room', 'Actors Changing Room'),
    L('troupe-changing-rooms', 'Troupe Changing Rooms'),
    L('meeting-rooms-4th', '4th Floor Meeting Rooms'),
    L('offices-2nd', '2nd Floor Offices'),
    L('c-ramp', 'C Ramp'),
    L('mr-biggs-corridors', 'Mr. Biggs Corridors'),
    L('external-areas', 'External Areas', 'external areas and approaches'),
    L('car-park', 'Multi-level Car Park'),
    L('vip-car-park', 'VIP Car Park'),
  ],
  zones: [
    {
      id: 'zone-1',
      name: 'Zone 1 — Stage, Backstage & Offices',
      managers: 1,
      posts: [
        area('z1-journalist-foyer', 'Journalist Foyer', 1, ['journalist-foyer']),
        area('z1-actors-changing-room', 'Actors Changing Room', 1, ['actors-changing-room']),
        area('z1-troupe-changing-rooms', 'Troupe Changing Rooms', 1, ['troupe-changing-rooms']),
        area('z1-meeting-rooms-4th', '4th Floor Meeting Rooms', 1, ['meeting-rooms-4th']),
        area('z1-main-bowl-backstage', 'Main Bowl Backstage', 2, ['main-bowl']),
        area('z1-main-bowl-stage', 'Main Bowl Stage', 2, ['main-bowl']),
        area('z1-main-bowl-centre-seats', 'Main Bowl ground-floor centre seats', 2, ['main-bowl']),
        area('z1-offices-2nd', '2nd Floor Offices', 1, ['offices-2nd']),
        area('z1-c-ramp', 'C Ramp', 1, ['c-ramp']),
        area('z1-mr-biggs-corridors', 'Mr. Biggs corridors', 1, ['mr-biggs-corridors']),
        restroom('z1-actors-toilets', 'Actors Changing Room toilets — attendants', 1, 1, ['actors-changing-room']),
      ],
    },
    {
      id: 'zone-2',
      name: 'Zone 2 — Entrance B, Banquet & Exhibition',
      managers: 1,
      posts: [
        area('z2-banquet-hall', 'Banquet Hall and lobby', 4, ['banquet-hall']),
        area('z2-exhibition-hall-1', 'Exhibition Hall 1 and lobby', 3, ['exhibition-hall-1']),
        area('z2-exhibition-hall-2', 'Exhibition Hall 2 and lobby', 3, ['exhibition-hall-2']),
        area('z2-entrance-b-reception', 'Entrance B reception and lobby', 2, ['entrance-b']),
        area('z2-hall-concessions', 'Banquet Hall and Exhibition Hall concessions', 2, ['banquet-hall', 'exhibition-hall-1', 'exhibition-hall-2']),
        area('z2-4th-floor-concessions', '4th Floor concessions and lobby', 2, ['entrance-b']),
        area('z2-entrance-b-ramp', 'Entrance B ramp', 1, ['entrance-b']),
        area('z2-entrance-b-stairs', 'Entrance B Ground to 4th Floor (stairs and landings)', 2, ['entrance-b']),
        area('z2-main-bowl-seating-b', 'Main Bowl seating — Entrance B to centre parting', 4, ['main-bowl']),
        area('z2-entrance-b-lifts', 'Entrance B lifts (4)', 1, ['entrance-b']),
        restroom('z2-hall-restrooms', 'Banquet and Exhibition Hall restrooms — attendants', 3, 3, ['banquet-hall', 'exhibition-hall-1', 'exhibition-hall-2']),
        restroom('z2-bowl-toilets-b', 'Main Bowl floor toilets at B — attendants', 2, 2, ['main-bowl']),
      ],
    },
    {
      id: 'zone-3',
      name: 'Zone 3 — Entrance D & Cinemas',
      managers: 1,
      posts: [
        area('z3-cinemas', 'Cinema Halls 1, 2 & 3 and concession', 3, ['cinema-1', 'cinema-2', 'cinema-3'], { share: true }),
        area('z3-entrance-d-lobby', 'Entrance D lobby, ramp to 2nd Floor and lifts (4)', 1, ['entrance-d']),
        area('z3-entrance-d-2nd', 'Entrance D 2nd Floor lobby', 1, ['entrance-d']),
        area('z3-entrance-d-3rd', 'Entrance D 3rd Floor', 1, ['entrance-d']),
        area('z3-entrance-d-4th', 'Entrance D 4th Floor and concession', 1, ['entrance-d']),
        area('z3-entrance-d-bowl-floor', 'Entrance D Main Bowl floor', 1, ['main-bowl']),
        area('z3-main-bowl-seating-d', 'Main Bowl seating — Entrance D to middle seating', 2, ['main-bowl']),
        restroom('z3-cinema-restrooms', 'Cinema restrooms — attendants', 1, 1, ['cinema-1', 'cinema-2', 'cinema-3']),
        restroom('z3-bowl-toilets-d', 'Main Bowl floor toilets at D — attendants', 2, 2, ['main-bowl']),
      ],
    },
    {
      id: 'zone-4',
      name: 'Zone 4 — VIP & Upper Levels',
      managers: 1,
      posts: [
        area('z4-vip-ground-2nd', 'VIP Ground to 2nd Floor', 2, ['vip-floors']),
        area('z4-vip-3rd-4th', 'VIP 3rd to 4th Floor', 2, ['vip-floors']),
        area('z4-vip-bar-lounge', 'VIP Bar and Lounge', 2, ['vip-lounge']),
        area('z4-rooftop-terrace', 'Rooftop Terrace', 1, ['rooftop-terrace']),
        area('z4-floor-6', '6th Floor', 1, ['floor-6']),
        area('z4-floor-7', '7th Floor', 1, ['floor-7']),
        area('z4-main-bowl-upper-seating', 'Main Bowl 6th and 7th Floor seating', 2, ['main-bowl']),
        area('z4-vip-lifts', 'VIP lifts (6)', 1, ['vip-floors', 'vip-lounge', 'rooftop-terrace', 'floor-6', 'floor-7']),
        restroom('z4-vip-restrooms-wing-a', 'VIP restrooms, Wing A 4th Floor — attendants', 2, 2, ['vip-floors', 'vip-lounge']),
        restroom('z4-vip-restrooms-3rd', 'VIP restrooms, 3rd Floor — attendants', 1, 1, ['vip-floors']),
      ],
    },
    {
      id: 'zone-5',
      name: 'Zone 5 — External & Car Parks',
      managers: 1,
      posts: [
        area('z5-external-areas', 'External areas and approaches', 5, ['external-areas']),
        area('z5-car-park', 'Multi-level Car Park', 6, ['car-park']),
        area('z5-vip-car-park', 'VIP Car Park', 2, ['vip-car-park']),
      ],
    },
  ],
}
