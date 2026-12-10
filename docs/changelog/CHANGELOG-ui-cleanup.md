# UI cleanup (frontend only)

Goal: a calmer, more consistent interface that is easier to scan. No behaviour, API or database changes.

- **Design system** (`index.css`): one look for buttons, inputs, cards, tables, tabs and notices; consistent focus ring,
  thin scrollbars, tabular numbers. New reusable classes: `page-header`, `page-title`, `page-subtitle`, `page-actions`,
  `card-header`, `card-title`, `card-link`, `table-clean`, `tab`, `notice-*`, `btn-sm`.
- **Sidebar**: 16 links grouped into Stock / Events / Reports / Setup with small headings, clearer active marker.
- **Header**: lighter Back button; the Dashboard shortcut only shows on small screens (the sidebar covers it on desktop).
- **Content area**: centred with a maximum width so wide screens are not stretched; screens fade in gently.
- **Dashboard**: Receive / Issue actions moved to the top; stat cards are links with a short description and soft tinted icons.
- **All pages**: titles and subtitles use the same style. Activity page lost its duplicate "Dashboard" link.
- **Dialogs, pagination, empty states, badges**: softer, consistent styling.
- **Department History**: shorter intro text and header actions that wrap neatly.

Files: frontend/src/index.css, components/{Layout,Modal,Pagination,EmptyState,ActivityRow,StatusBadge}.jsx, pages/*.jsx (titles), pages/{Dashboard,DepartmentHistory,ActivityPage}.jsx
