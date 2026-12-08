// Run: node --test akwad_erpnext_fixes/tests/report_print_bundles.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

function load(bundle, frappe_overrides = {}) {
	const frappe = {
		provide(name) {
			this.akwad_report = this.akwad_report || {};
		},
		utils: { escape_html: (s) => String(s) },
		boot: {},
		ui: {},
		datetime: { str_to_user: () => "05-11-2026", get_datetime_as_string: () => "x" },
		...frappe_overrides,
	};
	const sandbox = { frappe, __: (s, args) => (args ? s.replace("{0}", args[0]) : s), $: () => {} };
	vm.createContext(sandbox);
	const file = path.join(__dirname, "../public/js", bundle);
	vm.runInContext(fs.readFileSync(file, "utf8"), sandbox);
	return frappe.akwad_report;
}

const CORE_ROWS =
	'<div class="filter-row">\n\t<strong>Company:</strong> Acme\n</div>' +
	'<div class="filter-row">\n\t<strong>Include Dimensions:</strong> Yes\n</div>' +
	'<div class="filter-row">\n\t<strong>Show Remarks:</strong> No\n</div>';

test("build_header renders a centred title block with company and period", () => {
	const ns = load("report_print_style.bundle.js");
	const html = ns.build_header({ title: "T", company: "Acme", period: "a to b" });
	assert.match(html, /akwad-report-title"><div class="akwad-report-printed-on">Printed on 05-11-2026<\/div><h2>T<\/h2><div class="akwad-report-company">Acme<\/div><div class="akwad-report-period">a to b<\/div>/);
	assert.doesNotMatch(html, /akwad-report-filters/);
});

test("filter strip keeps value filters inline and turns Yes/No filters into on/off pills", () => {
	const ns = load("report_print_style.bundle.js");
	const html = ns.build_header({ title: "T", filters_html: CORE_ROWS });
	assert.match(html, /<span class="filter-row"><strong>Company<\/strong>Acme<\/span>/);
	assert.match(html, /akwad-report-options"><strong>Options<\/strong>/);
	assert.match(html, /<span class="akwad-pill akwad-pill-on">Include Dimensions<\/span>/);
	assert.match(html, /<span class="akwad-pill">Show Remarks<\/span>/);
	assert.doesNotMatch(html, /Yes|No</);
});

test("filter strip falls back to core's markup when the row shape is unknown", () => {
	const ns = load("report_print_style.bundle.js");
	const html = ns.build_header({ title: "T", filters_html: '<p class="filter-row">X</p>' });
	assert.match(html, /akwad-report-filters"><p class="filter-row">X<\/p>/);
});

test("build_header omits the filter box when filters_html is empty", () => {
	const ns = load("report_print_style.bundle.js");
	assert.doesNotMatch(ns.build_header({ title: "T", filters_html: null }), /akwad-report-filters/);
});

test("structural CSS carries no color, font-family or var()", () => {
	const ns = load("report_print_style.bundle.js");
	assert.doesNotMatch(ns.CSS, /#[0-9a-f]{3,6}\b|font-family|var\(|display:\s*flex|gap:/i);
});

test("get_style_tag embeds the Akwad theme from boot, with the structural CSS", () => {
	const ns = load("report_print_style.bundle.js", { boot: { akwad_report_theme_css: ".akwad-report{color:#111}" } });
	const tag = ns.get_style_tag();
	assert.ok(tag.includes(".akwad-report{color:#111}"));
	assert.ok(tag.includes("akwad-report-table"));
});

test("letterhead_footer is skipped when core already renders it (repeat_header_footer)", () => {
	const ns = load("report_print_style.bundle.js");
	const settings = { with_letter_head: 1, letter_head: { footer: "F" } };
	assert.match(ns.letterhead_footer(settings), /akwad-letterhead-footer">F</);
	assert.strictEqual(ns.letterhead_footer({ ...settings, repeat_header_footer: 1 }), "");
});

test("title block keeps a small gap below the letterhead", () => {
	const ns = load("report_print_style.bundle.js");
	assert.match(ns.CSS, /\.akwad-report-title \{[^}]*margin: 4px 0 16px/);
});

test("Printed on line is part of the header, and no trailing footer helper remains", () => {
	const ns = load("report_print_style.bundle.js");
	assert.match(ns.build_header({ title: "T" }), /akwad-report-printed-on">Printed on 05-11-2026<\/div><h2>T/);
	assert.strictEqual(ns.footer, undefined);
});

const GL_DEFAULT = { supports_templates: true, printed_fieldnames: ["voucher_no", "debit"] };
const GL_CUSTOMER_VIEW = { supports_templates: true, printed_fieldnames: ["voucher_no", "debit", "against_voucher"] };
const VISIBLE_COLUMNS = [
	{ fieldname: "voucher_no", label: "Voucher No" },
	{ fieldname: "cost_center", label: "Cost Center" },
	{ fieldname: "against_voucher", label: "Against Voucher" },
	{ fieldname: "project", label: "Project" },
];

function load_picker({ support_by_format = {}, template_columns = [], labels_by_format = {} } = {}) {
	const calls = [];
	const ns = load("report_print_dialog.bundle.js", {
		boot: { akwad_report_printed_columns: labels_by_format },
		model: { can_create: () => false, can_write: () => false },
		call(method, args) {
			calls.push(args.print_format || args.template);
			const message = method.endsWith("get_template_columns")
				? template_columns
				: support_by_format[args.print_format];
			return { then: (fn) => fn({ message }) };
		},
	});
	const picker = new ns.TemplatePicker("General Ledger", VISIBLE_COLUMNS);
	const section = picker.get_fields().find((df) => df.fieldname === "akwad_columns_section");
	return { picker, calls, is_shown: (print_format) => section.depends_on({ print_format }) };
}

// Stands in for the prompt dialog: the MultiCheck rebuilds its selection from
// each option's `checked` flag on refresh, as core's control does.
function attach_fake_dialog(picker, values = {}) {
	const control = {
		df: {},
		selected_options: [],
		get_value() {
			return this.selected_options;
		},
		refresh() {
			this.selected_options = this.df.options.filter((o) => o.checked).map((o) => o.value);
		},
		refresh_input() {},
	};
	const html_field = { $wrapper: { empty: () => ({ toggle() {} }) } };
	let refreshed = 0;
	picker.dialog = {
		refresh_dependency: () => refreshed++,
		get_value: (fieldname) => values[fieldname],
		get_field: (fieldname) => (fieldname === "extra_columns" ? control : html_field),
	};
	return { control, refreshed: () => refreshed };
}

const option_values = (picker) => picker.column_options.map((o) => o.value);

test("Columns section shows for any format that supports templates and hides for others", () => {
	const { picker, is_shown } = load_picker({
		support_by_format: { "GL - Customer View": GL_CUSTOMER_VIEW, "GL - Plain": { supports_templates: false } },
	});
	const { refreshed } = attach_fake_dialog(picker);

	assert.strictEqual(is_shown("GL - Customer View"), false, "hidden until the check answers");
	picker.select_format("GL - Customer View");
	picker.select_format("GL - Plain");

	assert.strictEqual(is_shown("GL - Customer View"), true);
	assert.strictEqual(is_shown("GL - Plain"), false);
	assert.strictEqual(is_shown(null), false);
	assert.strictEqual(refreshed(), 2);
});

test("format check runs once per format and is chained onto core's print_format change", () => {
	const { picker, calls } = load_picker({ support_by_format: { A: GL_DEFAULT, B: GL_CUSTOMER_VIEW } });
	let core_change_called = false;
	const fields = [{ fieldname: "print_format", change: () => (core_change_called = true) }];

	picker.watch_format_field(fields);
	fields[0].change.call({ get_value: () => "A" });
	picker.select_format("B");
	picker.select_format("A");

	assert.deepStrictEqual(calls, ["A", "B"]);
	assert.ok(core_change_called);
});

test("optional columns change with the format and drop what it prints itself", () => {
	const { picker } = load_picker({
		support_by_format: { "GL - Default": GL_DEFAULT, "GL - Customer View": GL_CUSTOMER_VIEW },
	});
	const { control } = attach_fake_dialog(picker);

	picker.select_format("GL - Default");
	assert.deepStrictEqual(option_values(picker), ["cost_center", "against_voucher", "project"]);
	control.selected_options = ["cost_center", "against_voucher"];

	picker.select_format("GL - Customer View");
	assert.deepStrictEqual(option_values(picker), ["cost_center", "project"]);
	assert.deepStrictEqual([...control.get_value()], ["cost_center"], "ticks that still fit are kept");
});

test("template applies again on format change; a column the format prints gets no checkbox", () => {
	const { picker } = load_picker({
		support_by_format: { "GL - Default": GL_DEFAULT, "GL - Customer View": GL_CUSTOMER_VIEW },
		template_columns: ["project", "against_voucher", "cost_center"],
	});
	const { control } = attach_fake_dialog(picker, { report_print_template: "General Ledger - T" });

	picker.select_format("GL - Default");
	picker.apply_template("General Ledger - T");
	assert.deepStrictEqual([...control.get_value()], ["project", "against_voucher", "cost_center"]);
	control.selected_options = ["against_voucher"];

	picker.select_format("GL - Customer View");
	assert.deepStrictEqual([...control.get_value()], ["project", "cost_center"], "template order, not checkbox order");
	assert.deepStrictEqual([...picker.saved_columns], ["project", "cost_center"]);
	assert.strictEqual(picker.is_modified(), false);
});

test("always-included labels come from the registry by format name, empty for other formats", () => {
	const { picker } = load_picker({
		support_by_format: { "GL - Default": GL_DEFAULT, "GL - Customer View": GL_CUSTOMER_VIEW },
		labels_by_format: { "GL - Default": ["Date", "Debit"] },
	});

	picker.select_format("GL - Default");
	assert.deepStrictEqual([...picker.static_column_labels], ["Date", "Debit"]);
	picker.select_format("GL - Customer View");
	assert.deepStrictEqual([...picker.static_column_labels], []);
});
