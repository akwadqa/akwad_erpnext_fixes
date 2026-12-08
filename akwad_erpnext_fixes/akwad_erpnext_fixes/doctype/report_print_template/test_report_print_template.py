# Copyright (c) 2026, Akwad Programming and Contributors
# See license.txt

import frappe
from frappe.tests import IntegrationTestCase

from akwad_erpnext_fixes.akwad_erpnext_fixes.doctype.report_print_template.report_print_template import (
	PRINTED_COLUMNS_BY_FORMAT,
	create_template,
	get_format_column_support,
	get_report_columns_query,
	get_template_columns,
	report_query,
	update_template_columns,
)

EXTRA_TEST_RECORD_DEPENDENCIES = []
# Report's dependency chain reaches ERPNext's Company test module, which
# creates master data at import time and collides with this live dev
# site's existing records. These tests use the site's real General Ledger
# report, so the walk isn't needed.
IGNORE_TEST_RECORD_DEPENDENCIES = ["Report"]


class IntegrationTestReportPrintTemplate(IntegrationTestCase):
	"""Integration tests for ReportPrintTemplate."""

	def make_test_template(self, columns):
		name = "General Ledger - Test Template"
		frappe.delete_doc("Report Print Template", name, force=True)
		frappe.get_doc({
			"doctype": "Report Print Template",
			"report": "General Ledger",
			"template_name": "Test Template",
			"columns": [{"field": fieldname} for fieldname in columns],
		}).insert(ignore_permissions=True)
		self.addCleanup(lambda: frappe.delete_doc("Report Print Template", name, force=True))
		return name

	def make_report_print_format(self, name, report, html):
		frappe.delete_doc("Print Format", name, force=True)
		frappe.get_doc({
			"doctype": "Print Format",
			"name": name,
			"print_format_for": "Report",
			"report": report,
			"print_format_type": "JS",
			"custom_format": 1,
			"standard": "No",
			"html": html,
		}).insert(ignore_permissions=True)
		self.addCleanup(lambda: frappe.delete_doc("Print Format", name, force=True))

	def test_template_form_offers_all_report_columns(self):
		# The print dialog, not the form, drops the fields a format prints itself
		options = get_report_columns_query(report="General Ledger")
		fieldnames = {o["value"] for o in options}

		self.assertIn("balance", fieldnames)
		self.assertIn("cost_center", fieldnames)

	def test_get_template_columns_preserves_row_order(self):
		name = self.make_test_template(["cost_center", "against_voucher"])

		self.assertEqual(get_template_columns(name), ["cost_center", "against_voucher"])
		self.assertEqual(get_template_columns(None), [])

	def test_update_template_columns_replaces_rows(self):
		name = self.make_test_template(["cost_center"])

		update_template_columns(template=name, fields=["against_voucher", "cost_center"])

		self.assertEqual(get_template_columns(name), ["against_voucher", "cost_center"])

	def test_create_template_inserts_and_returns_name(self):
		name = "General Ledger - Created Template"
		frappe.delete_doc("Report Print Template", name, force=True)
		self.addCleanup(lambda: frappe.delete_doc("Report Print Template", name, force=True))

		created = create_template(
			report="General Ledger",
			template_name="Created Template",
			fields='["cost_center", "against_voucher"]',
		)

		self.assertEqual(created, name)
		self.assertEqual(get_template_columns(name), ["cost_center", "against_voucher"])

	def test_create_template_requires_create_permission(self):
		self.addCleanup(lambda: frappe.set_user("Administrator"))
		frappe.set_user("Guest")

		with self.assertRaises(frappe.PermissionError):
			create_template(report="General Ledger", template_name="No Perm", fields=[])

	def test_report_query_offers_only_reports_with_template_format(self):
		# Trial Balance has a "Trial Balance Standard" format, which ignores extra_columns
		reports = [row[0] for row in report_query("Report", "", "name", 0, 20, {})]

		self.assertIn("General Ledger", reports)
		self.assertNotIn("Trial Balance", reports)

	def test_validate_rejects_report_without_template_format(self):
		self.make_report_print_format("Trial Balance - Plain Test", "Trial Balance", "<table></table>")
		doc = frappe.get_doc({
			"doctype": "Report Print Template",
			"report": "Trial Balance",
			"template_name": "No Template Format",
		})

		with self.assertRaises(frappe.ValidationError):
			doc.insert(ignore_permissions=True)

	def test_validate_accepts_any_format_that_supports_templates(self):
		self.make_report_print_format(
			"Trial Balance - Columns Test",
			"Trial Balance",
			"{% var extra_columns = frappe.akwad_report.get_extra_columns(print_settings.extra_columns, columns); %}",
		)
		name = "Trial Balance - Any Format"
		self.addCleanup(lambda: frappe.delete_doc("Report Print Template", name, force=True))

		frappe.get_doc({
			"doctype": "Report Print Template",
			"report": "Trial Balance",
			"template_name": "Any Format",
		}).insert(ignore_permissions=True)

		self.assertIn("Trial Balance", [row[0] for row in report_query("Report", "Trial", "name", 0, 20, {})])

	def test_format_column_support_reads_the_format_html(self):
		self.make_report_print_format("General Ledger - Plain Test", "General Ledger", "<table></table>")

		self.assertTrue(get_format_column_support("General Ledger - Default")["supports_templates"])
		self.assertFalse(get_format_column_support("General Ledger - Plain Test")["supports_templates"])

	def test_printed_fieldnames_of_default_format_match_the_old_hand_written_list(self):
		printed = get_format_column_support("General Ledger - Default")["printed_fieldnames"]

		self.assertEqual(
			set(printed),
			{
				"posting_date", "voucher_type", "voucher_no", "account", "bill_no",
				"party", "against", "remarks", "debit", "credit", "balance",
			},
		)

	def test_printed_fieldnames_read_only_row_references(self):
		self.make_report_print_format(
			"General Ledger - Fixed Against Voucher Test",
			"General Ledger",
			"{% var extra_columns = []; %}<td>{%= row.against_voucher %}</td>"
			"<td>{%= data_row.project %} {%= filters.party %} {%= row.against_voucher %}</td>",
		)

		support = get_format_column_support("General Ledger - Fixed Against Voucher Test")

		self.assertEqual(support["printed_fieldnames"], ["against_voucher"])

	def test_format_column_support_applies_core_print_permission(self):
		self.addCleanup(lambda: frappe.set_user("Administrator"))
		frappe.set_user("Guest")

		with self.assertRaises(frappe.PermissionError):
			get_format_column_support("General Ledger - Default")

	def test_boot_injects_printed_column_labels(self):
		bootinfo = frappe._dict()

		from akwad_erpnext_fixes.boot import boot_session
		boot_session(bootinfo)

		self.assertIs(bootinfo.akwad_report_printed_columns, PRINTED_COLUMNS_BY_FORMAT)
		self.assertIn("General Ledger - Default", bootinfo.akwad_report_printed_columns)
