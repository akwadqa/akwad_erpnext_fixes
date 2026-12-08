// Copyright (c) 2026, Akwad Programming and contributors
// For license information, please see license.txt

// Injects a named-column-template picker into the native print dialog of
// every query report. It shows only for a Print Format that follows the
// format contract (spec "report-print-columns-any-format"). The picker's
// MultiCheck mirrors core's own Pick Columns visually but uses its own
// fieldname (`extra_columns`), because core nulls `columns` whenever a Print
// Format is chosen and force-swaps the template to print_grid when it is set
// (spec Lesson 6).
frappe.provide("frappe.akwad_report");

(function (ns) {
	var METHOD_BASE =
		"akwad_erpnext_fixes.akwad_erpnext_fixes.doctype.report_print_template.report_print_template.";

	function get_report_name() {
		var route = frappe.get_route();
		if (!route || route[0] !== "query-report" || !frappe.query_report) return null;
		return frappe.query_report.report_name;
	}

	// One instance per dialog open: owns the injected fields and their behavior.
	function TemplatePicker(report_name, visible_columns) {
		this.report_name = report_name;
		this.visible_columns = visible_columns || [];
		// Rebuilt per Print Format: the visible columns the format does not print itself.
		this.column_options = [];
		// Labels of what the format always prints. Kept out of the MultiCheck
		// (spec Lesson 9); empty for a format without registered labels.
		this.static_column_labels = [];
		// The selected template's columns as stored, and the subset that has a
		// checkbox for the current format; both null = no template selected.
		this.template_columns = null;
		this.saved_columns = null;
		this.applied_template = null;
		// Print format name -> {supports_templates, printed_fieldnames}; null
		// while the check runs.
		this.format_support = {};
		this.print_format = null;
		this.dialog = null;
	}

	TemplatePicker.prototype.has_options = function () {
		return this.visible_columns.length > 0;
	};

	// Appended after core's fields, under one section that only shows once a
	// Print Format is chosen — core's own Pick Columns shows only while none
	// is (`depends_on: "eval: !doc.print_format"`), so the two pickers never
	// appear together. Only a format that follows the contract renders the
	// selection, so the section also waits for the server's support check.
	TemplatePicker.prototype.get_fields = function () {
		var picker = this;
		return [
			{
				fieldtype: "Section Break",
				fieldname: "akwad_columns_section",
				label: __("Columns"),
				depends_on: function (doc) {
					var support = picker.format_support[doc.print_format];
					return !!(doc.print_format && support && support.supports_templates);
				},
			},
			{
				fieldtype: "Link",
				fieldname: "report_print_template",
				label: __("Column Template"),
				options: "Report Print Template",
				placeholder: __("Default"),
				only_select: 1,
				get_query: function () {
					return { filters: { report: picker.report_name } };
				},
				change: function () {
					picker.apply_template(this.get_value());
				},
			},
			{
				fieldtype: "MultiCheck",
				fieldname: "extra_columns",
				label: __("Optional Columns"),
				columns: 2,
				sort_options: false,
				options: this.column_options,
				on_change: function () {
					picker.refresh_actions();
				},
			},
			{
				fieldtype: "HTML",
				fieldname: "template_actions",
			},
			{
				fieldtype: "HTML",
				fieldname: "static_columns_html",
			},
		];
	};

	// Core's print_format field has no change hook of its own; chain one so
	// each newly chosen format gets its support check.
	TemplatePicker.prototype.watch_format_field = function (fields) {
		var picker = this;
		var df = fields.filter(function (f) {
			return f.fieldname === "print_format";
		})[0];
		if (!df) return;

		var original_change = df.change;
		df.change = function () {
			picker.select_format(this.get_value());
			if (original_change) return original_change.apply(this, arguments);
		};
	};

	// Checks each format once on the server, then fits the options to it.
	TemplatePicker.prototype.select_format = function (print_format) {
		var picker = this;
		if (print_format === this.print_format) return;
		this.print_format = print_format || null;
		if (!print_format) return;

		if (print_format in this.format_support) {
			if (this.format_support[print_format]) this.apply_format(print_format);
			return;
		}

		this.format_support[print_format] = null;
		frappe
			.call(METHOD_BASE + "get_format_column_support", { print_format: print_format })
			.then(function (r) {
				picker.format_support[print_format] = r.message || null;
				if (picker.print_format === print_format) picker.apply_format(print_format);
				if (picker.dialog) picker.dialog.refresh_dependency();
			});
	};

	// The options are the visible columns minus what the format prints itself,
	// so no field prints twice (spec Lesson 9). The selected template applies
	// again over them; without a template, the ticks that still fit are kept.
	TemplatePicker.prototype.apply_format = function (print_format) {
		var support = this.format_support[print_format];
		if (!support || !support.supports_templates) return;

		var printed = support.printed_fieldnames || [];
		this.column_options = this.visible_columns
			.filter(function (df) {
				return printed.indexOf(df.fieldname) === -1;
			})
			.map(function (df) {
				return { label: __(df.label, null, df.parent), value: df.fieldname };
			});
		var labels_by_format = frappe.boot.akwad_report_printed_columns || {};
		this.static_column_labels = (labels_by_format[print_format] || []).map(function (label) {
			return __(label);
		});
		if (!this.dialog) return;

		var control = this.dialog.get_field("extra_columns");
		var previous_selection = (control.get_value() || []).slice();
		this.saved_columns = this.template_columns && this.get_available(this.template_columns);
		var selection = this.saved_columns || this.get_available(previous_selection);

		this.column_options.forEach(function (option) {
			option.checked = selection.indexOf(option.value) !== -1;
		});
		control.df.options = this.column_options;
		control.refresh();
		// refresh() reads the ticks in checkbox order; the format prints them in
		// selection order, so restore the template's order.
		this.set_selection(selection);
		this.render_static_columns();
	};

	// A template field without a checkbox (printed by the format, or absent from
	// this run's columns, e.g. a dimension) cannot be selected.
	TemplatePicker.prototype.get_available = function (fieldnames) {
		var available = this.column_options.map(function (o) {
			return o.value;
		});
		return fieldnames.filter(function (fieldname) {
			return available.indexOf(fieldname) !== -1;
		});
	};

	// A single muted line, not disabled checkboxes: these can't be toggled,
	// so they shouldn't look like controls. Kept out of the MultiCheck — see
	// the constructor comment.
	TemplatePicker.prototype.render_static_columns = function () {
		if (!this.dialog) return;
		var $wrapper = this.dialog.get_field("static_columns_html").$wrapper.empty();
		if (!this.static_column_labels.length) return;

		$('<div class="text-muted small">')
			.append($('<span class="bold">').text(__("Always included:")))
			.append(document.createTextNode(" " + this.static_column_labels.join(", ")))
			.appendTo($wrapper);
	};

	TemplatePicker.prototype.apply_template = function (template_name) {
		var picker = this;
		// The Link fires change on blur too (e.g. when clicking a checkbox),
		// which would re-apply the template over the user's edit.
		if ((template_name || null) === picker.applied_template) return;
		picker.applied_template = template_name || null;
		if (!template_name) {
			picker.template_columns = null;
			picker.saved_columns = null;
			picker.set_selection([]);
			return;
		}
		frappe
			.call(METHOD_BASE + "get_template_columns", { template: template_name })
			.then(function (r) {
				picker.template_columns = r.message || [];
				picker.saved_columns = picker.get_available(picker.template_columns);
				picker.set_selection(picker.saved_columns);
			});
	};

	TemplatePicker.prototype.set_selection = function (fieldnames) {
		var control = this.dialog.get_field("extra_columns");
		control.selected_options = fieldnames.slice();
		control.refresh_input();
		this.refresh_actions();
	};

	TemplatePicker.prototype.is_modified = function () {
		if (this.saved_columns === null || !this.dialog) return false;
		var selected = (this.dialog.get_field("extra_columns").get_value() || []).slice().sort();
		var saved = this.saved_columns.slice().sort();
		return JSON.stringify(selected) !== JSON.stringify(saved);
	};

	// MultiCheck rebuilds its checkboxes from each option's `checked` flag
	// whenever the dialog re-evaluates depends_on (e.g. right after a toggle),
	// which would undo the user's change. Keep the flags in step with the selection.
	TemplatePicker.prototype.sync_checked_options = function () {
		var selected = this.dialog.get_field("extra_columns").selected_options || [];
		this.column_options.forEach(function (option) {
			option.checked = selected.indexOf(option.value) !== -1;
		});
	};

	// One inline row under the checkboxes: a short note and, if permitted,
	// the matching button. Update and Create are mutually exclusive (template
	// selected or not), so they share the row instead of stacking.
	TemplatePicker.prototype.refresh_actions = function () {
		if (!this.dialog) return;
		this.sync_checked_options();
		var action = this.get_action();
		var $wrapper = this.dialog.get_field("template_actions").$wrapper.empty().toggle(!!action);
		if (!action) return;

		var $row = $(
			'<div class="flex align-center justify-between" style="gap: var(--padding-sm); padding-bottom: var(--padding-sm);">'
		).append($('<span class="text-muted small">').text(action.message));
		if (action.label) {
			$('<button class="btn btn-xs btn-default" style="flex-shrink: 0;">')
				.text(action.label)
				.on("click", action.click)
				.appendTo($row);
		}
		$row.appendTo($wrapper);
	};

	// Returns {message, label, click} for the row, or null when nothing applies.
	// label is null when the user may see the note but not act on it.
	TemplatePicker.prototype.get_action = function () {
		var template_name = this.dialog.get_value("report_print_template");

		if (template_name) {
			if (!this.is_modified()) return null;
			var short_name = template_name.replace(this.report_name + " - ", "");
			return {
				message: __("Modified from template"),
				label: frappe.model.can_write("Report Print Template")
					? __('Update "{0}"', [short_name])
					: null,
				click: this.update_template.bind(this),
			};
		}

		var selection = this.dialog.get_field("extra_columns").get_value() || [];
		if (!selection.length || !frappe.model.can_create("Report Print Template")) return null;
		return {
			message: __("Reuse this selection later?"),
			label: __("Save as Template"),
			click: this.create_template.bind(this),
		};
	};

	TemplatePicker.prototype.create_template = function () {
		var picker = this;
		var fields = this.dialog.get_field("extra_columns").get_value() || [];
		// By click time the frappe.prompt swap is long restored (it only lives
		// for the original get_print_settings call), so this is core's prompt.
		frappe.prompt(
			{
				fieldtype: "Data",
				fieldname: "template_name",
				label: __("Template Name"),
				reqd: 1,
			},
			function (values) {
				frappe
					.call(METHOD_BASE + "create_template", {
						report: picker.report_name,
						template_name: values.template_name,
						fields: fields,
					})
					.then(function (r) {
						// Triggers the Link's change -> apply_template, which syncs
						// saved_columns and hides this button again.
						picker.dialog.set_value("report_print_template", r.message);
						frappe.show_alert({
							message: __("Template created"),
							indicator: "green",
						});
					});
			},
			__("New Column Template"),
			__("Create")
		);
	};

	TemplatePicker.prototype.update_template = function () {
		var picker = this;
		var template_name = this.dialog.get_value("report_print_template");
		var fields = this.dialog.get_field("extra_columns").get_value() || [];
		frappe
			.call(METHOD_BASE + "update_template_columns", {
				template: template_name,
				fields: fields,
			})
			.then(function () {
				picker.saved_columns = fields.slice();
				picker.refresh_actions();
				frappe.show_alert({ message: __("Template updated"), indicator: "green" });
			});
	};

	var original_get_print_settings = frappe.ui.get_print_settings;

	// No hook exists for the print-settings dialog (spec Lesson 10). The
	// narrowest extension point is wrapping get_print_settings and, for
	// enabled reports only, intercepting its synchronous frappe.prompt call
	// to append our fields (spec Lesson 14).
	frappe.ui.get_print_settings = function (pdf, callback, letter_head, visible_columns) {
		var report_name = get_report_name();
		if (!report_name) return original_get_print_settings.apply(this, arguments);

		var picker = new TemplatePicker(report_name, visible_columns);
		if (!picker.has_options()) return original_get_print_settings.apply(this, arguments);

		var original_prompt = frappe.prompt;
		try {
			frappe.prompt = function (fields, prompt_callback) {
				var rest = Array.prototype.slice.call(arguments, 2);
				var wrapped_callback = function (values) {
					// get_values() drops empty values instead of overwriting, and
					// print_settings is one shared session-lifetime object (spec
					// Lesson 12) — normalize so a previous run's choice can't leak
					// into this one, and keep the template name off it entirely.
					values.extra_columns = values.extra_columns || [];
					delete values.report_print_template;
					return prompt_callback(values);
				};
				picker.watch_format_field(fields);
				var dialog = original_prompt.apply(
					frappe,
					[fields.concat(picker.get_fields()), wrapped_callback].concat(rest)
				);
				picker.dialog = dialog;
				picker.render_static_columns();
				picker.refresh_actions();
				// Core can open the dialog with a format already chosen.
				picker.select_format(dialog.get_value("print_format"));
				return dialog;
			};
			return original_get_print_settings.apply(this, arguments);
		} finally {
			frappe.prompt = original_prompt;
		}
	};

	// Exposed for the test harness.
	ns.TemplatePicker = TemplatePicker;
	ns.get_report_name = get_report_name;
})(frappe.akwad_report);
