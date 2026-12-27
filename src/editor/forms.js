import {
  PDFCheckBox,
  PDFDropdown,
  PDFOptionList,
  PDFRadioGroup,
  PDFTextField
} from 'pdf-lib';

export function describeFormFields(pdfDoc) {
  const form = pdfDoc.getForm();
  const fields = form.getFields();
  return fields.map((field, index) => {
    const name = field.getName();
    const readOnly = typeof field.isReadOnly === 'function' ? field.isReadOnly() : false;
    const required = typeof field.isRequired === 'function' ? field.isRequired() : false;
    if (field instanceof PDFTextField) {
      return {
        index,
        name,
        kind: field.isMultiline() ? 'textarea' : 'text',
        value: field.getText() || '',
        readOnly,
        required
      };
    }
    if (field instanceof PDFCheckBox) {
      return {
        index,
        name,
        kind: 'checkbox',
        value: field.isChecked(),
        readOnly,
        required
      };
    }
    if (field instanceof PDFRadioGroup) {
      return {
        index,
        name,
        kind: 'radio',
        value: field.getSelected() || '',
        options: field.getOptions(),
        readOnly,
        required
      };
    }
    if (field instanceof PDFDropdown) {
      const selected = field.getSelected();
      return {
        index,
        name,
        kind: 'select',
        value: selected[0] || '',
        options: field.getOptions(),
        readOnly,
        required
      };
    }
    if (field instanceof PDFOptionList) {
      return {
        index,
        name,
        kind: 'multiselect',
        value: field.getSelected(),
        options: field.getOptions(),
        readOnly,
        required
      };
    }
    return {
      index,
      name,
      kind: 'unsupported',
      value: '',
      readOnly: true,
      required: false
    };
  });
}

export function renderFormFieldElements(container, descriptors) {
  container.replaceChildren();
  if (!descriptors.length) {
    const empty = document.createElement('p');
    empty.className = 'form-empty';
    empty.textContent = 'This PDF has no fillable form fields.';
    container.appendChild(empty);
    return;
  }

  for (const field of descriptors) {
    const row = document.createElement('div');
    row.className = 'form-field-row';

    if (field.kind === 'checkbox') {
      const label = document.createElement('label');
      label.className = 'form-checkbox-label';
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = Boolean(field.value);
      input.disabled = field.readOnly;
      input.dataset.formField = String(field.index);
      input.dataset.formKind = 'checkbox';
      const text = document.createElement('span');
      text.textContent = field.required ? `${field.name} *` : field.name;
      label.append(input, text);
      row.appendChild(label);
      container.appendChild(row);
      continue;
    }

    const label = document.createElement('label');
    label.className = 'form-label';
    const title = document.createElement('span');
    title.className = 'form-label-text';
    title.textContent = field.required ? `${field.name} *` : field.name;
    label.appendChild(title);

    if (field.kind === 'text') {
      const input = document.createElement('input');
      input.type = 'text';
      input.value = String(field.value || '');
      input.disabled = field.readOnly;
      input.dataset.formField = String(field.index);
      input.dataset.formKind = 'text';
      label.appendChild(input);
    } else if (field.kind === 'textarea') {
      const textarea = document.createElement('textarea');
      textarea.rows = 3;
      textarea.value = String(field.value || '');
      textarea.disabled = field.readOnly;
      textarea.dataset.formField = String(field.index);
      textarea.dataset.formKind = 'textarea';
      label.appendChild(textarea);
    } else if (field.kind === 'select') {
      const select = document.createElement('select');
      select.disabled = field.readOnly;
      select.dataset.formField = String(field.index);
      select.dataset.formKind = 'select';
      const blank = document.createElement('option');
      blank.value = '';
      blank.textContent = 'Select an option...';
      select.appendChild(blank);
      for (const optionValue of field.options || []) {
        const option = document.createElement('option');
        option.value = optionValue;
        option.textContent = optionValue;
        if (optionValue === field.value) option.selected = true;
        select.appendChild(option);
      }
      label.appendChild(select);
    } else if (field.kind === 'multiselect') {
      const select = document.createElement('select');
      select.multiple = true;
      select.size = Math.min(5, Math.max(3, (field.options || []).length));
      select.disabled = field.readOnly;
      select.dataset.formField = String(field.index);
      select.dataset.formKind = 'multiselect';
      const selectedSet = new Set(Array.isArray(field.value) ? field.value : []);
      for (const optionValue of field.options || []) {
        const option = document.createElement('option');
        option.value = optionValue;
        option.textContent = optionValue;
        if (selectedSet.has(optionValue)) option.selected = true;
        select.appendChild(option);
      }
      label.appendChild(select);
    } else if (field.kind === 'radio') {
      const group = document.createElement('div');
      group.className = 'form-radio-group';
      for (const optionValue of field.options || []) {
        const radioLabel = document.createElement('label');
        radioLabel.className = 'form-radio-option';
        const input = document.createElement('input');
        input.type = 'radio';
        input.name = `pdf-radio-${field.index}`;
        input.value = optionValue;
        input.checked = optionValue === field.value;
        input.disabled = field.readOnly;
        input.dataset.formField = String(field.index);
        input.dataset.formKind = 'radio';
        const span = document.createElement('span');
        span.textContent = optionValue;
        radioLabel.append(input, span);
        group.appendChild(radioLabel);
      }
      label.appendChild(group);
    } else {
      const note = document.createElement('span');
      note.className = 'form-unsupported';
      note.textContent = 'Unsupported field type (preserved unchanged)';
      label.appendChild(note);
    }

    row.appendChild(label);
    container.appendChild(row);
  }
}

export function applyFormFieldValues(pdfDoc, container) {
  const fields = pdfDoc.getForm().getFields();
  const radioSelections = new Map();

  container.querySelectorAll('[data-form-field]').forEach(element => {
    const fieldIndex = Number(element.dataset.formField);
    const kind = element.dataset.formKind;
    const field = fields[fieldIndex];
    if (!field || element.disabled) return;

    if (kind === 'checkbox' && field instanceof PDFCheckBox) {
      if (element.checked) field.check();
      else field.uncheck();
      return;
    }
    if ((kind === 'text' || kind === 'textarea') && field instanceof PDFTextField) {
      field.setText(element.value);
      return;
    }
    if (kind === 'select' && field instanceof PDFDropdown) {
      if (element.value) field.select(element.value);
      else field.clear();
      return;
    }
    if (kind === 'multiselect' && field instanceof PDFOptionList) {
      const values = [...element.selectedOptions].map(option => option.value);
      field.select(values);
      return;
    }
    if (kind === 'radio') {
      if (element.checked) radioSelections.set(fieldIndex, element.value);
      else if (!radioSelections.has(fieldIndex)) radioSelections.set(fieldIndex, '');
    }
  });

  for (const [fieldIndex, value] of radioSelections.entries()) {
    const field = fields[fieldIndex];
    if (!(field instanceof PDFRadioGroup)) continue;
    if (value) field.select(value);
    else field.clear();
  }
}
