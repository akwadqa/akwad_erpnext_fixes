# Copyright (c) 2026, Akwad Programming and contributors
# For license information, please see license.txt

import re

import frappe
from frappe import _
from frappe.model.document import Document


class ReportPrintTemplate(Document):
	def validate(self):
		if self.report not in get_reports_with_template_formats():
			frappe.throw(
				_("Report {0} has no enabled Print Format that supports column templates").format(
					frappe.bold(self.report)
				)
			)


def get_reports_with_template_formats():
	formats = frappe.get_all(
		"Print Format",
		filters={"print_format_for": "Report", "print_format_type": "JS", "disabled": 0},
		fields=["report", "html"],
	)
	return list({f.report for f in formats if supports_templates(f.html)})


def supports_templates(html):
	# A format that reads the dialog's selection renders it (spec "The format contract").
	return "extra_columns" in (html or "")


@frappe.whitelist()
def get_format_column_support(print_format: str):
	# Core's getter applies the report and print permission checks.
	from frappe.desk.query_report import get_print_format_data

	html = get_print_format_data(print_format)["html"]
	return {
		"supports_templates": supports_templates(html),
		"printed_fieldnames": get_printed_fieldnames(html),
	}


def get_printed_fieldnames(html):
	# Contract rule 5: the format reads report fields as `row.<fieldname>`. The
	# dialog keeps only names that are report columns, so other names are harmless.
	return sorted(set(re.findall(r"\brow\.([A-Za-z_]\w*)", html or "")))


@frappe.whitelist()
@frappe.validate_and_sanitize_search_inputs
def report_query(doctype, txt, searchfield, start, page_len, filters):
	reports = get_reports_with_template_formats()
	if not reports:
		return []

	return frappe.get_list(
		"Report",
		filters={"name": ["in", reports]},
		or_filters={"name": ["like", f"%{txt}%"]} if txt else None,
		fields=["name"],
		limit_start=start,
		limit=page_len,
		order_by="name",
		as_list=True,
	)


# Per print format: labels of the table columns it always prints, in order, for
# the dialog's "Always included" line. A format not listed shows no line.
# Remarks is absent: the report's own show_remarks filter governs it.
PRINTED_COLUMNS_BY_FORMAT = {
	"General Ledger - Default": ["Date", "Particulars", "Party", "Debit", "Credit", "Balance"],
}


def get_report_columns(report):
	# Script report column sets are computed at runtime, not stored as
	# DocFields, so the only generic way to read them is to run the report.
	from frappe.desk.query_report import run

	filters = {
		"company": frappe.defaults.get_user_default("Company") or frappe.db.get_value("Company", {}, "name"),
		"from_date": frappe.utils.add_months(frappe.utils.today(), -1),
		"to_date": frappe.utils.today(),
		# Best-effort: some optional columns (e.g. General Ledger's Cost
		# Center) are themselves gated behind a filter toggle. Enable the
		# common ones so the picker offers the fullest column set.
		"include_dimensions": 1,
		"show_remarks": 1,
	}

	result = run(report_name=report, filters=filters)
	columns = result.get("columns") or []

	return [{"fieldname": c.get("fieldname"), "label": c.get("label")} for c in columns if c.get("fieldname")]


@frappe.whitelist()
def get_report_columns_query(txt=None, report=None, **kwargs):
	if not report:
		return []

	# All columns: a template serves every format of its report, and the print
	# dialog drops the ones the selected format prints itself.
	txt = (txt or "").lower()

	return [
		{"value": c["fieldname"], "label": c["label"]}
		for c in get_report_columns(report)
		if not txt or txt in (c["label"] or "").lower() or txt in c["fieldname"].lower()
	]


@frappe.whitelist()
def get_template_columns(template=None):
	if not template:
		return []

	rows = frappe.get_all(
		"Report Print Template Column",
		filters={"parenttype": "Report Print Template", "parent": template},
		fields=["field"],
		order_by="idx",
	)
	return [row.field for row in rows]


@frappe.whitelist()
def update_template_columns(template=None, fields=None):
	if isinstance(fields, str):
		fields = frappe.parse_json(fields)

	doc = frappe.get_doc("Report Print Template", template)
	doc.columns = []
	for fieldname in fields or []:
		doc.append("columns", {"field": fieldname})
	doc.save()


@frappe.whitelist()
def create_template(report=None, template_name=None, fields=None):
	if isinstance(fields, str):
		fields = frappe.parse_json(fields)

	doc = frappe.get_doc({
		"doctype": "Report Print Template",
		"report": report,
		"template_name": template_name,
		"columns": [{"field": fieldname} for fieldname in fields or []],
	})
	# insert() enforces create permission, mirroring update_template_columns'
	# reliance on doc.save() for write permission
	doc.insert()
	return doc.name
