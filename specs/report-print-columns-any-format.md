# Column Templates for Any Report Print Format

Status: proposed on 2026-11-10. Phase 10 and Phase 11 done on 2026-12-08.

Parent spec: `report-print-formats.md`. This spec extends its "Column
choice" design and reverses three of its decisions (see Decisions).

## Goal

A report can have more than one Print Format. The column template picker
in the print dialog must work with each of them, not only with
`<Report Name> - Default`.

Example:

1. An admin creates a Print Format for General Ledger named
   `GL - Customer View`.
2. A user opens the print dialog on General Ledger and selects
   `GL - Customer View`.
3. The "Columns" section shows. The user selects the template
   `Customer Summarized`.
4. The user checks one more column, "Against Voucher", for this print
   only.
5. The user prints. The output uses the `GL - Customer View` layout and
   shows the template columns plus "Against Voucher".

## Answer: does it work if the format follows the structure?

Yes for the rendering. No for the dialog, until two gates change.

Rendering already works with any format. The dialog writes the selection
to `print_settings.extra_columns`, and core passes `print_settings` to
every report Print Format. The helpers `get_extra_columns()`,
`render_extra_headers()` and `render_extra_cells()` in
`report_print_style.bundle.js` do not depend on a report or a format.
A format that calls them prints the selected columns.

Core also lists the second format already. The "Print Format" Link in
the dialog shows every enabled JS Print Format of the current report
(`frappe/public/js/frappe/form/print_utils.js`).

Two gates in this app block the example today:

- The "Columns" section shows only when the selected format is
  `<Report Name> - Default` (`TemplatePicker.get_fields` in
  `report_print_dialog.bundle.js`).
- `Report Print Template.validate()` accepts a report only when it has a
  `<Report Name> - Default` format.

One more part is correct for one format per report only. The list of
fields that a format prints itself is stored per report in
`PRINT_COLUMNS_BY_REPORT`. Two formats of the same report can print
different fields. See "Fields the format prints itself".

## The format contract

A Print Format supports column templates when its `html` follows these
rules. A format that does not follow them prints normally and the dialog
does not show the "Columns" section for it.

1. Read the selection once, before the table:

   ```
   {% var extra_columns = frappe.akwad_report.get_extra_columns(print_settings.extra_columns, columns); %}
   ```

2. Print the extra headers at the position where the columns must show:

   ```
   {%= frappe.akwad_report.render_extra_headers(extra_columns) %}
   ```

3. Print the extra cells at the same position in each body row. The third
   argument is false for rows that must show empty cells, such as group
   and total rows:

   ```
   {%= frappe.akwad_report.render_extra_cells(row, extra_columns, is_entry) %}
   ```

4. Add `extra_columns.length` to each `colspan` that covers the full
   table width.

5. Name the row variable `row` and read report fields as
   `row.<fieldname>`. The app reads these references to know which fields
   the format prints itself (Phase 11).

The format is free in all other respects: layout, title, fixed columns,
styles, and whether it calls `get_style_tag()` and `build_header()`.

The column templates stay per report. One template serves every format
of its report.

## Fields the format prints itself

A field that the format prints in a fixed column must not show as an
optional column. If it does, it prints twice (parent spec, Lesson 9).

Today `PRINT_COLUMNS_BY_REPORT["General Ledger"]["excluded_fieldnames"]`
holds this list by hand. With two formats, one list per report is wrong
for one of them. For example, `GL - Customer View` can print
`against_voucher` in a fixed column, or can omit `party`.

Design: get the list from the format's `html`. Each `row.<fieldname>`
reference that matches a report column is a field that the format prints
itself. Checked against `General Ledger - Default` on 2026-11-10: the
references in its `html` are the same eleven fieldnames as the
hand-written list.

Limits of this method:

- It depends on rule 5 of the contract. A format that reads
  `data[i].party` hides that field from the check.
- A field that the format only reads in a condition also counts as
  printed. This errs on the safe side: the field is not offered, and it
  cannot print twice.

This method also answers the open question in the parent spec about
hand-written exclusion lists at mass rollout.

## Design

### Server

New whitelisted method in `report_print_template.py`:

`get_format_column_support(print_format)` returns
`{"supports_templates": bool, "printed_fieldnames": [...]}`.

- It gets the `html` through `frappe.desk.query_report
  .get_print_format_data`, so core's report and print permission checks
  apply.
- `supports_templates` is true when the `html` references
  `extra_columns`.
- `printed_fieldnames` is the list of `row.<fieldname>` references
  (Phase 11).

`ReportPrintTemplate.validate()` and `report_query` accept a report that
has one or more enabled JS report Print Formats that support templates.
`get_reports_with_default_print_format()` is replaced by a function with
that rule.

The `field` Autocomplete on the `Report Print Template` form offers all
columns of the report (Phase 11). The form cannot know which format the
user will select, so the dialog does the filtering.

### Dialog

`report_print_dialog.bundle.js`:

- When the "Print Format" value changes, the picker calls
  `get_format_column_support` and keeps the result per format name. The
  "Columns" section `depends_on` reads that result.
- The dialog can open with a format already selected
  (`default_print_format` in core). The picker runs the same check when
  the dialog opens.
- The optional column checkboxes are rebuilt for the selected format:
  the visible report columns minus `printed_fieldnames` (Phase 11).
- When the user changes the format, the picker applies the selected
  template again over the new options. A template column that has no
  checkbox is dropped. The selection keeps the template's order, because
  the format prints the extra columns in selection order. Without a
  template, the ticks that still have a checkbox stay selected.
- The server returns every `row.<fieldname>` reference. The dialog
  compares them with the visible report columns, so a reference that is not
  a report column has no effect.
- The "Always included" line shows only when the registry has
  `printed_columns` for the selected format. For other formats the line
  is hidden.

The wrap of `frappe.ui.get_print_settings` and the `frappe.prompt`
interception stay as they are (parent spec, Lesson 14).

### Registry

After Phase 11, `PRINT_COLUMNS_BY_REPORT` no longer decides which reports
have the picker and no longer holds `excluded_fieldnames`. It keeps only
the `printed_columns` labels for the "Always included" line, keyed by
format name. The boot payload shrinks to that.

## Phases (tracer bullets)

### Phase 10 — Tracer bullet: a second General Ledger format

Scope: the example in Goal works end to end. The exclusion list stays
per report.

1. Add `get_format_column_support` with `supports_templates` only.
2. Show the "Columns" section for any format of an enabled report that
   supports templates.
3. Change the template validation and `report_query` to the new rule.
4. Create `GL - Customer View` on `akw.localhost` by hand as the test
   format. It follows the contract and prints the same fixed fields as
   `General Ledger - Default`.
5. Tests. Python: the support check, and validation with and without a
   supporting format. Node: the section shows for a supporting format
   and hides for a format without the helpers.
6. Live check on `akw.localhost`: print and PDF with a template plus a
   one-time column.

Known limit of this phase: a second format that prints different fixed
fields than Default gets a wrong optional list.

### Phase 11 — Printed fields per format

1. Add `printed_fieldnames` to `get_format_column_support`.
2. Rebuild the checkbox options when the format changes.
3. Remove `excluded_fieldnames` from the registry and the enablement
   check from boot. Key `printed_columns` by format name.
4. Offer all report columns in the `Report Print Template` form.
5. Tests. Python: the derived list for `General Ledger - Default` equals
   the old hand-written list. Node: options change with the format, and a
   template column that the format prints itself gets no checkbox.
6. Live check with a variant of `GL - Customer View` that prints
   `against_voucher` in a fixed column.

## Decisions

Reversed from the parent spec:

- "Exactly one Print Format per report, always." That decision rejected
  more formats as a way to vary columns. It still holds for that purpose.
  A second format is now allowed when the layout or the audience is
  different.
- Phase 6 item 2: the "Columns" section depends on
  `<Report Name> - Default`. It now depends on the contract.
- Phase 7 item 1: a template needs a `<Report Name> - Default` format. It
  now needs any format that supports templates.

Kept:

- The picker stays inside the native print dialog. No second dialog.
- Templates are per report and are named presets. A change to the
  checkboxes without a save applies to one print only.
- `Report Print Template` permissions do not change.

## Open questions

1. Naming. The parent spec names formats `<Report Name> - Default`. Do
   more formats need a rule such as `<Report Name> - <View Name>`? The
   design does not depend on the name.
2. Who creates the formats. Core forces `standard = "No"` on report Print
   Formats (parent spec, Lesson 4). A format that an admin creates in the
   UI exists only in that site's database. A format that must ship with
   the app needs a JSON file under `print_format/`, like the Default
   one.
3. The "Always included" line for formats that are not in the registry.
   The proposal hides it. The other option is to read the labels from the
   `<th>` cells of the format.
