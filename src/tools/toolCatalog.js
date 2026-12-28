export const TOOL_CATEGORIES = [
  { id: 'all', label: 'All tools' },
  { id: 'organize', label: 'Organize' },
  { id: 'edit', label: 'Edit' },
  { id: 'convert', label: 'Convert' },
  { id: 'security', label: 'Security' },
  { id: 'inspector', label: 'Inspector' },
  { id: 'extras', label: 'Extras' }
];

export const TOOL_CATALOG = [
  // Organize
  {
    id: 'organize-grid',
    label: 'Page organizer',
    category: 'organize',
    summary: 'Reorder, rotate, duplicate, extract, insert blank, and delete pages visually.',
    fullDescription: 'Arrange every page of one or more documents on a fast visual thumbnail grid. Drag pages to reorder, fix sideways scans, insert blank pages, and prune unwanted sheets with full Undo/Redo support.',
    features: [
      'Drag-and-drop page reordering across one or multiple merged files',
      'One-click 90° left/right rotation and page duplication',
      'Insert blank pages or delete selected ranges with Undo/Redo',
      'Multi-select pages for batch rotation, cropping, or export'
    ],
    inputs: 'PDF, DOCX, PNG, JPG, WebP',
    keywords: 'merge split reorder rotate duplicate delete blank crop pages',
    requiresDocument: true,
    outputKind: 'workspace',
    icon: 'grid'
  },
  {
    id: 'merge-pages',
    label: 'Merge PDFs',
    category: 'organize',
    summary: 'Combine multiple PDF, DOCX, or image files into one ordered document.',
    fullDescription: 'Queue several PDFs, Word documents, and images together and stitch them into a single unified PDF workspace right in your browser—no file size limits or server uploads.',
    features: [
      'Mix PDFs, DOCX documents, PNG, JPEG, and WebP files in one merge',
      'Reorder queued files before importing into the workspace',
      'Fine-tune exact page sequence visually after merging',
      '100% local assembly with full Undo support'
    ],
    inputs: 'PDF, DOCX, PNG, JPG, WebP',
    keywords: 'combine join append merge files',
    requiresDocument: false,
    outputKind: 'workspace',
    icon: 'merge'
  },
  {
    id: 'reverse-pages',
    label: 'Reverse order',
    category: 'organize',
    summary: 'Flip all or selected pages into reverse sequence in one click.',
    fullDescription: 'Instantly invert page ordering to fix backwards scans or double-sided stacks fed in reverse. Changes apply straight to the workspace so you can verify and undo anytime.',
    features: [
      'Flip the entire document from last page to first in one click',
      'Preserves rotations, text, images, and form structures',
      'Works seamlessly with Undo/Redo inside Organize mode',
      'Also available as a reusable node inside the Pipeline builder'
    ],
    inputs: 'PDF',
    keywords: 'reverse invert flip backwards order pages',
    requiresDocument: true,
    outputKind: 'workspace',
    icon: 'reverse'
  },
  {
    id: 'n-up',
    label: 'N-up layout',
    category: 'organize',
    summary: 'Place 2, 4, 6, 9, or 16 PDF pages onto each output sheet.',
    fullDescription: 'Combine multiple document pages onto a single printable grid sheet—ideal for lecture handouts, slide decks, proof sheets, and compact paper printing.',
    features: [
      'Choose 2, 4, 6, 9, or 16 pages per sheet',
      'Pick Letter, A4, or Legal sheets in portrait or landscape',
      'Optional hairline page borders and configurable margins',
      'Vector-sharp embedding that keeps text crisp'
    ],
    inputs: 'PDF',
    keywords: 'nup n-up multiple pages per sheet booklet handout grid',
    requiresDocument: true,
    outputKind: 'pdf',
    icon: 'layout'
  },
  {
    id: 'split-advanced',
    label: 'Split by count / size',
    category: 'organize',
    summary: 'Partition a PDF into fixed page chunks or target file-size archives.',
    fullDescription: 'Break large PDFs into evenly sized page bundles or approximate file-size parts, neatly packaged into a single downloadable ZIP archive named by page range.',
    features: [
      'Split every N pages (e.g., 1 page per file or 5-page packets)',
      'Split by approximate maximum file size for email attachments',
      'Automatic sequential naming with page-range labels',
      'Packages every generated PDF into one instant ZIP download'
    ],
    inputs: 'PDF',
    keywords: 'split chunk size zip burst separate divide',
    requiresDocument: true,
    outputKind: 'zip',
    icon: 'split'
  },
  {
    id: 'extract-images',
    label: 'Extract images',
    category: 'organize',
    summary: 'Pull embedded raster images out of PDF pages and download as PNG or ZIP.',
    fullDescription: 'Scan every page of your PDF to locate embedded photos, charts, and raster graphics, preview them in a gallery, and download individual PNGs or a full ZIP archive.',
    features: [
      'Detects embedded XObject, inline, and mask raster images',
      'Previews each extracted asset with dimensions and source page',
      'Download any single image as PNG or bundle all as a ZIP',
      'Processes locally without uploading sensitive artwork'
    ],
    inputs: 'PDF',
    keywords: 'extract images pictures photos assets export png',
    requiresDocument: true,
    outputKind: 'zip',
    icon: 'images'
  },
  {
    id: 'remove-blanks',
    label: 'Remove blank pages',
    category: 'extras',
    summary: 'Detect mostly white or empty pages, preview candidates, and remove selected ones.',
    fullDescription: 'Automatically scan scanned packets for empty backs or nearly blank sheets using adjustable whiteness sensitivity. Review each detected candidate before removing it.',
    features: [
      'Adjustable whiteness threshold percentage for scanned docs',
      'Checks both pixel luminance and text layer presence',
      'Interactive candidate list so you choose exactly what to delete',
      'Sends removals through Organize Undo/Redo for safe recovery'
    ],
    inputs: 'PDF',
    keywords: 'blank empty white detect delete clean scan',
    requiresDocument: true,
    outputKind: 'workspace',
    icon: 'clean'
  },

  // Edit
  {
    id: 'edit-studio',
    label: 'Edit PDF content',
    category: 'edit',
    summary: 'Inline native text editing, drawings, shapes, images, highlights, and redaction.',
    fullDescription: 'Open the full interactive PDF Editor to tweak native text lines inline, place annotations, highlight passages, insert images, draw freehand ink, and position shapes with magnetic snapping.',
    features: [
      'Inline native text editing with reflow and font awareness',
      'Text boxes, highlights, freehand pen, shapes, and image overlays',
      'Optional rulers, alignment guides, and magnetic snapping',
      'Continuous or single-page zoomable canvas with Edit Undo/Redo'
    ],
    inputs: 'PDF',
    keywords: 'edit text annotate draw highlight shape image whiteout stamp',
    requiresDocument: true,
    outputKind: 'workspace',
    icon: 'edit'
  },
  {
    id: 'sign-pdf',
    label: 'Sign visually',
    category: 'edit',
    summary: 'Draw, type, or upload a signature and place it anywhere on the page.',
    fullDescription: 'Create a reusable personal signature by drawing with mouse or touch, typing in script style, or importing an image—then drag, resize, and place it onto any page.',
    features: [
      'Smooth drawing canvas tailored for mouse, trackpad, and touch',
      'Upload a transparent PNG or photo of your signature',
      'Saves locally for quick reuse across documents',
      'Resize and position freely with full Undo support'
    ],
    inputs: 'PDF',
    keywords: 'sign signature autograph initials',
    requiresDocument: true,
    outputKind: 'workspace',
    icon: 'sign'
  },
  {
    id: 'stamp-watermark',
    label: 'Stamp & watermark',
    category: 'edit',
    summary: 'Add rotated stamps, watermarks, headers, footers, dates, or page numbers.',
    fullDescription: 'Mark drafts, confidential reports, and finalized packets with custom diagonal watermarks, approval stamps, headers, footers, dynamic dates, or automatic page numbering.',
    features: [
      'Preset stamps such as CONFIDENTIAL, DRAFT, APPROVED, and COPY',
      'Custom diagonal watermarks with opacity, size, and color control',
      'Dynamic headers and footers with date and page-number tokens',
      'Apply to the active page or across the entire document'
    ],
    inputs: 'PDF',
    keywords: 'stamp watermark header footer date number confidential draft',
    requiresDocument: true,
    outputKind: 'workspace',
    icon: 'stamp'
  },
  {
    id: 'crop-pages',
    label: 'Crop pages',
    category: 'edit',
    summary: 'Trim margins across the active page, selected pages, or entire document.',
    fullDescription: 'Remove excess white borders, printer bleed marks, or scanner edges cleanly. Specify exact top, right, bottom, and left trim margins and apply them to one page or all pages.',
    features: [
      'Independent top, right, bottom, and left margin controls',
      'Apply crop to current page, selected pages, or whole document',
      'Non-destructive preview inside the workspace with Undo/Redo',
      'Preserves sharp vector content and selectable text'
    ],
    inputs: 'PDF',
    keywords: 'crop trim margins resize bounds',
    requiresDocument: true,
    outputKind: 'workspace',
    icon: 'crop'
  },
  {
    id: 'bates-number',
    label: 'Bates numbering',
    category: 'extras',
    summary: 'Stamp sequential legal or archival Bates IDs with prefix, suffix, and padding.',
    fullDescription: 'Add clean, consistent sequential identifiers to every page for legal discovery, compliance filings, and archival indexing with live formatting previews.',
    features: [
      'Custom prefix, suffix, starting index, and zero-padding width',
      'Six placement corners/centers across top and bottom margins',
      'Font size, color, and opacity customization with live sample',
      'Available both standalone and inside multi-step Pipelines'
    ],
    inputs: 'PDF',
    keywords: 'bates legal numbering index sequential stamp archive',
    requiresDocument: true,
    outputKind: 'pdf',
    icon: 'hash'
  },
  {
    id: 'overlay-pdf',
    label: 'Overlay / underlay PDF',
    category: 'extras',
    summary: 'Layer letterheads, backgrounds, or another PDF above or beneath each page.',
    fullDescription: 'Composite a second PDF on top of (overlay) or behind (underlay) your active document—great for company stationery, watermarks, form templates, and draft backgrounds.',
    features: [
      'Switch between Overlay (above) and Underlay (behind) modes',
      'Repeat last overlay page, cycle pages, or apply to page 1 only',
      'Adjustable transparency for subtle backgrounds or bold stamps',
      'Auto-scales overlay artwork proportionally to each base page'
    ],
    inputs: '2 PDF files',
    keywords: 'overlay underlay letterhead background composite layer merge',
    requiresDocument: true,
    outputKind: 'pdf',
    icon: 'layers'
  },
  {
    id: 'grayscale-pdf',
    label: 'Convert to grayscale',
    category: 'extras',
    summary: 'Render pages in monochrome grayscale for printing or lower visual contrast.',
    fullDescription: 'Transform color brochures, slides, and scans into crisp black-and-white monochrome PDFs to save color ink and ensure consistent print contrast.',
    features: [
      'Balanced luminance conversion for readable text and photos',
      'Adjustable render scale and JPEG quality settings',
      'Ideal for laser printing and archival monochrome copies',
      'Runs completely client-side with live page progress'
    ],
    inputs: 'PDF',
    keywords: 'grayscale black white monochrome print ink',
    requiresDocument: true,
    outputKind: 'pdf',
    icon: 'contrast'
  },

  // Convert
  {
    id: 'images-to-pdf',
    label: 'Images to PDF',
    category: 'convert',
    summary: 'Bundle PNG, JPEG, or WebP images into a sized, oriented PDF document.',
    fullDescription: 'Turn screenshots, receipts, photos, or scanned pages into a clean, print-ready PDF with custom page sizes, margins, and automatic orientation matching.',
    features: [
      'Supports PNG, JPEG, and WebP images in any order',
      'Choose Letter, A4, Legal, or Fit-to-Image page sizes',
      'Control portrait/landscape orientation and outer margins',
      'Open directly in workspace or download immediately as PDF'
    ],
    inputs: 'PNG, JPG, WebP',
    keywords: 'image png jpg webp photo album convert pdf',
    requiresDocument: false,
    outputKind: 'pdf',
    icon: 'imageToPdf'
  },
  {
    id: 'text-to-pdf',
    label: 'Text / Markdown / HTML to PDF',
    category: 'convert',
    summary: 'Turn plain text, Markdown notes, or local HTML files into clean PDF pages.',
    fullDescription: 'Paste notes, write Markdown headings and lists, or load a local HTML file to generate a cleanly paginated, readable PDF with proper margins and typography.',
    features: [
      'Supports plain text, Markdown formatting, and simple HTML',
      'Automatic word wrapping and multi-page pagination',
      'Upload a local file or paste content directly in the dialog',
      'No external rendering server required—instant local output'
    ],
    inputs: 'TXT, MD, HTML',
    keywords: 'text markdown md html convert create write generate pdf',
    requiresDocument: false,
    outputKind: 'pdf',
    icon: 'docToPdf'
  },
  {
    id: 'pdf-to-images',
    label: 'PDF to images',
    category: 'convert',
    summary: 'Export PDF pages locally as PNG images with sharp rendering.',
    fullDescription: 'Rasterize one page or your entire PDF into crisp, high-resolution PNG images ready for presentations, social sharing, or design mockups.',
    features: [
      'Crisp browser-native rendering at high pixel resolution',
      'Exports cleanly without compression artifacts',
      'Download individual pages straight to your device',
      'Works completely offline inside your browser'
    ],
    inputs: 'PDF',
    keywords: 'pdf to png jpg image raster export',
    requiresDocument: true,
    outputKind: 'images',
    icon: 'pdfToImage'
  },
  {
    id: 'pdf-to-text',
    label: 'PDF to text',
    category: 'convert',
    summary: 'Extract plain text across all pages into a downloadable .txt file.',
    fullDescription: 'Pull selectable text from every page in clean reading order and export it as a lightweight UTF-8 `.txt` file for notes, indexing, or editing.',
    features: [
      'Extracts text across every page with page boundary markers',
      'Handles multi-page reports and articles quickly',
      'Produces a clean, universal plain-text `.txt` download',
      'Processes sensitive text strictly inside your browser'
    ],
    inputs: 'PDF',
    keywords: 'pdf to txt plain text extract copy',
    requiresDocument: true,
    outputKind: 'txt',
    icon: 'text'
  },
  {
    id: 'pdf-to-csv',
    label: 'PDF to CSV',
    category: 'convert',
    summary: 'Cluster text columns by row position and export clean editable CSV data.',
    fullDescription: 'Detect row and column alignments in structured PDFs like invoices, bank statements, and schedules, preview the parsed grid, and download an Excel-ready CSV file.',
    features: [
      'Spatial row/column clustering with safe CSV quoting',
      'Instant table preview before downloading',
      'Compatible with Excel, Google Sheets, and Numbers',
      'Pick specific page ranges or extract the whole file'
    ],
    inputs: 'PDF',
    keywords: 'pdf to csv spreadsheet excel table rows columns export',
    requiresDocument: true,
    outputKind: 'csv',
    icon: 'table'
  },
  {
    id: 'pdf-to-docx',
    label: 'PDF to DOCX',
    category: 'convert',
    summary: 'Build a structured Word (.docx) document from extracted text and page breaks.',
    fullDescription: 'Convert selectable PDF content into an editable Microsoft Word (.docx) archive with preserved paragraph grouping and page breaks so you can revise text easily.',
    features: [
      'Generates a valid OpenXML `.docx` archive client-side',
      'Groups lines into editable paragraphs with page breaks',
      'Works with Word, LibreOffice, and Google Docs',
      'Private local conversion with zero cloud upload'
    ],
    inputs: 'PDF',
    keywords: 'pdf to word docx document convert export',
    requiresDocument: true,
    outputKind: 'docx',
    icon: 'docx'
  },
  {
    id: 'compress-pdf',
    label: 'Compress PDF',
    category: 'convert',
    summary: 'Optimize PDF streams locally without rasterizing selectable text.',
    fullDescription: 'Shrink bloated PDF files by cleaning redundant object streams and applying optional image re-compression while keeping document pages sharp and readable.',
    features: [
      'Lossless object-stream repacking that keeps text selectable',
      'Optional lighter raster compression preset for heavy scans',
      'Shows before/after file size savings immediately',
      'Save as a download or apply straight to your workspace'
    ],
    inputs: 'PDF',
    keywords: 'compress shrink optimize reduce size mb kb',
    requiresDocument: true,
    outputKind: 'pdf',
    icon: 'compress'
  },

  // Security & Forms
  {
    id: 'protect-pdf',
    label: 'Password protect',
    category: 'security',
    summary: 'Encrypt PDFs locally using AES-256 or RC4 with printing and copying controls.',
    fullDescription: 'Lock confidential contracts, statements, and personal records with a user password and optional owner permissions—encrypted entirely on your own device.',
    features: [
      'Supports strong password protection with user & owner passwords',
      'Configurable printing, copying, and modification permissions',
      'Encryption happens strictly in-memory inside the browser',
      'Ready to share immediately via encrypted PDF download'
    ],
    inputs: 'PDF',
    keywords: 'encrypt password lock protect aes rc4 permissions security',
    requiresDocument: true,
    outputKind: 'pdf',
    icon: 'lock'
  },
  {
    id: 'unlock-pdf',
    label: 'Unlock PDF',
    category: 'security',
    summary: 'Decrypt password-protected PDF files directly in your browser.',
    fullDescription: 'Remove password restrictions from PDFs you own using the correct password so you can view, edit, merge, or archive them freely without repeated prompts.',
    features: [
      'Accepts any password-protected PDF with its known password',
      'Outputs a clean, unlocked copy ready for editing or merging',
      'Passwords never leave your computer or touch a server',
      'Clear error feedback if an incorrect password is entered'
    ],
    inputs: 'Encrypted PDF',
    keywords: 'decrypt unlock remove password open security',
    requiresDocument: false,
    outputKind: 'pdf',
    icon: 'unlock'
  },
  {
    id: 'redact-pdf',
    label: 'Redact content',
    category: 'security',
    summary: 'Permanently black out sensitive regions and rebuild redacted pages safely.',
    fullDescription: 'Cover private numbers, names, signatures, or confidential clauses inside the editor so sensitive areas are visually obscured and cleanly baked into exported pages.',
    features: [
      'Draw precise solid redaction boxes over sensitive content',
      'Bakes redacted regions permanently during export',
      'Review and adjust boxes before finalizing with Undo support',
      'Zero risk of exposing private data to third-party servers'
    ],
    inputs: 'PDF',
    keywords: 'redact censor blackout sensitive remove privacy',
    requiresDocument: true,
    outputKind: 'workspace',
    icon: 'redact'
  },
  {
    id: 'sanitize-pdf',
    label: 'Sanitize PDF',
    category: 'security',
    summary: 'Strip metadata, JavaScript actions, embedded files, and hidden triggers.',
    fullDescription: 'Scrub hidden metadata properties, embedded JavaScript, auto-open triggers, and attached files before sharing a PDF publicly or outside your organization.',
    features: [
      'Clears author, title, subject, creator, and XMP metadata',
      'Removes embedded JavaScript and suspicious open actions',
      'Detaches hidden embedded file payloads and links',
      'Reports each sanitized category clearly after completion'
    ],
    inputs: 'PDF',
    keywords: 'sanitize clean scrub javascript metadata attachments strip privacy',
    requiresDocument: true,
    outputKind: 'pdf',
    icon: 'shield'
  },
  {
    id: 'flatten-pdf',
    label: 'Flatten forms',
    category: 'security',
    summary: 'Bake interactive form fields into fixed, uneditable static page content.',
    fullDescription: 'Lock completed applications, invoices, and agreements by flattening interactive AcroForm fields directly into static page artwork so entries cannot be accidentally altered.',
    features: [
      'Turns text boxes, checkboxes, and dropdowns into static ink',
      'Ensures filled values display identically across all PDF viewers',
      'Ideal final step before emailing or archiving signed forms',
      'Also available as a step inside automated Pipelines'
    ],
    inputs: 'PDF with forms',
    keywords: 'flatten lock forms static fields annotations',
    requiresDocument: true,
    outputKind: 'pdf',
    icon: 'flatten'
  },
  {
    id: 'fill-forms',
    label: 'Fill PDF forms',
    category: 'security',
    summary: 'Complete text, checkbox, radio, and dropdown fields locally.',
    fullDescription: 'Detect and interact with native AcroForm fields right on the PDF page—type answers, toggle checkboxes, pick dropdown options, and export filled copies privately.',
    features: [
      'Interactive text inputs, checkboxes, radio groups, and selects',
      'Saves entered values right back into the exported PDF',
      'Works cleanly with both desktop keyboards and mobile touch',
      'Pair with Flatten forms when ready to lock final answers'
    ],
    inputs: 'PDF with AcroForms',
    keywords: 'forms acroform fill fields inputs checkboxes',
    requiresDocument: true,
    outputKind: 'workspace',
    icon: 'form'
  },
  {
    id: 'unlock-forms',
    label: 'Unlock read-only forms',
    category: 'security',
    summary: 'Clear read-only flags on locked AcroForm fields so they can be edited again.',
    fullDescription: 'Re-enable editing on PDF forms whose text boxes or checkboxes were marked read-only so you can make corrections without rebuilding the entire form.',
    features: [
      'Clears read-only field flags across detected AcroForms',
      'Preserves existing field values, layout, and appearance',
      'Reports how many form fields were unlocked',
      'Download the editable copy or continue filling locally'
    ],
    inputs: 'PDF with forms',
    keywords: 'unlock forms readonly read-only editable acroform',
    requiresDocument: true,
    outputKind: 'pdf',
    icon: 'key'
  },
  {
    id: 'metadata-details',
    label: 'Edit or strip metadata',
    category: 'security',
    summary: 'Inspect, update, or remove title, author, subject, keywords, and creator fields.',
    fullDescription: 'View and modify the internal document properties stored inside your PDF—update titles for cleaner search indexing or clear identifying author info before publishing.',
    features: [
      'Edit Title, Author, Subject, Keywords, and Creator fields',
      'One-click clear to strip identifying metadata properties',
      'Inspect live page count and file details side by side',
      'Changes apply straight to your exported document'
    ],
    inputs: 'PDF',
    keywords: 'metadata properties details author title strip remove',
    requiresDocument: true,
    outputKind: 'workspace',
    icon: 'info'
  },

  // Inspector & Automation
  {
    id: 'pdf-info',
    label: 'PDF info & diagnostics',
    category: 'inspector',
    summary: 'View PDF version, encryption, fonts, page boxes, forms, and export JSON.',
    fullDescription: 'Run a deep structural inspection on any PDF to audit header version, encryption flags, embedded fonts, page dimensions, annotations, and form fields with JSON export.',
    features: [
      'Inspect PDF version, encryption state, and file size',
      'Lists page boxes, rotations, fonts, bookmarks, and form count',
      'Flags potential security or compatibility items cleanly',
      'Export the complete diagnostics summary as structured JSON'
    ],
    inputs: 'PDF',
    keywords: 'info diagnostics report inspect fonts version json metadata',
    requiresDocument: true,
    outputKind: 'report',
    icon: 'inspect'
  },
  {
    id: 'bookmarks-editor',
    label: 'Bookmarks & outline',
    category: 'inspector',
    summary: 'Browse, add, rename, reorder, and save PDF navigation bookmarks.',
    fullDescription: 'Build or edit the clickable table-of-contents outline sidebar embedded inside a PDF so readers can jump effortlessly to chapters, exhibits, and key sections.',
    features: [
      'Reads existing PDF outline entries directly into an editor',
      'Add new bookmark titles linked to exact page numbers',
      'Rename, reorder, or remove outline items cleanly',
      'Writes standard PDF bookmarks readable in every viewer'
    ],
    inputs: 'PDF',
    keywords: 'bookmarks outline toc table of contents navigation index',
    requiresDocument: true,
    outputKind: 'pdf',
    icon: 'bookmark'
  },
  {
    id: 'pipeline-builder',
    label: 'Multi-tool pipeline',
    category: 'inspector',
    summary: 'Chain reverse, Bates, sanitize, flatten, grayscale, and encrypt into one run.',
    fullDescription: 'Design repeatable automated workflows on a connecting-node visual canvas. Wire inputs, page operations, stamps, optimizations, and security steps together—then run everything in one click.',
    features: [
      'Visual drag-and-wire node canvas with curved SVG connectors',
      'Includes Split, N-up, Compress, Watermark, Bates, Metadata, and Encrypt',
      'Right-side inspector drawer with live settings for every node',
      'Save reusable presets locally with full Pipeline Undo/Redo'
    ],
    inputs: 'PDF or Images',
    keywords: 'pipeline workflow automate batch chain sequence steps',
    requiresDocument: false,
    outputKind: 'pdf',
    icon: 'pipeline'
  },
  {
    id: 'split-bookmarks-ranges',
    label: 'Split by bookmarks & ranges',
    category: 'organize',
    summary: 'Split a PDF by outline chapters or custom ranges like 1-3, 5, 8-12 into a ZIP.',
    fullDescription: 'Break lengthy manuals, ebooks, and contracts into separate PDFs either automatically from the document outline bookmarks or using exact custom page ranges bundled into a downloadable ZIP.',
    features: [
      'Split by custom ranges such as 1-3, 5, 8-12 or open-ended ranges',
      'Auto-split by top-level or all embedded PDF outline bookmarks',
      'Sequential chapter naming with exact page-range labels',
      'Exports every generated section neatly inside one ZIP archive'
    ],
    inputs: 'PDF',
    keywords: 'split bookmarks outline chapters custom range zip extract divide',
    requiresDocument: true,
    outputKind: 'zip',
    icon: 'split'
  },
  {
    id: 'resize-pages',
    label: 'Resize / standardize pages',
    category: 'organize',
    summary: 'Normalize mixed PDF page sizes to uniform A4, Letter, Legal, A5, A3, or custom.',
    fullDescription: 'Standardize inconsistent scans, wide slides, and receipts to a single crisp print size while preserving aspect ratio or filling sheets edge to edge.',
    features: [
      'Standard presets: A4, US Letter, Legal, A5, A3, Tabloid, or custom points',
      'Auto, Portrait, or Landscape sheet orientation',
      'Fit (centered with optional margin) or Fill scaling modes',
      'Load straight into workspace or download as a clean PDF'
    ],
    inputs: 'PDF',
    keywords: 'resize standardize normalize page size a4 letter legal scale uniform',
    requiresDocument: true,
    outputKind: 'pdf',
    icon: 'resize'
  },
  {
    id: 'booklet-layout',
    label: 'Booklet imposition',
    category: 'organize',
    summary: 'Arrange pages for fold-and-staple saddle-stitch double-sided booklet printing.',
    fullDescription: 'Automatically pad to multiples of 4 and pair front/back spreads two-up on landscape sheets so you can print double-sided, fold in half, and staple into a finished booklet.',
    features: [
      'True saddle-stitch spread ordering with automatic blank-page padding',
      'Supports Letter, A4, and Legal landscape sheets',
      'Optional dashed center fold guide and subtle page borders',
      'Left-to-right or right-to-left binding order'
    ],
    inputs: 'PDF',
    keywords: 'booklet imposition fold staple saddle stitch zine duplex print',
    requiresDocument: true,
    outputKind: 'pdf',
    icon: 'booklet'
  },
  {
    id: 'image-qr-watermark',
    label: 'Image & QR watermark',
    category: 'edit',
    summary: 'Stamp a logo image or live-generated QR code across selected or all pages.',
    fullDescription: 'Brand documents with a PNG/JPEG/WebP logo or embed crisp, scannable QR codes linking to verification URLs, document IDs, or contact cards—positioned precisely or tiled across pages.',
    features: [
      'Upload PNG, JPG, or WebP logos with custom opacity, size, and rotation',
      'Built-in live QR code generator with custom foreground color and label',
      'Place at any corner, center, or tiled diagonal grid',
      'Scope to all pages, first, last, odd, even, or custom ranges'
    ],
    inputs: 'PDF + Image or Text/URL',
    keywords: 'watermark logo image qr code stamp brand url verification tile',
    requiresDocument: true,
    outputKind: 'pdf',
    icon: 'qr'
  },
  {
    id: 'ocr-pdf',
    label: 'Standalone OCR',
    category: 'convert',
    summary: 'Turn scanned PDFs into searchable PDFs or extract editable text locally.',
    fullDescription: 'Run in-browser optical character recognition using Tesseract to add an invisible selectable text layer over scanned pages or export recognized text directly as a `.txt` file.',
    features: [
      'Outputs either a searchable PDF or plain UTF-8 `.txt` transcript',
      'Multiple language packs supported right inside your browser',
      'Adjustable render DPI scale for crisp small-print recognition',
      'Live per-page progress with zero uploads to any server'
    ],
    inputs: 'Scanned PDF',
    keywords: 'ocr scan searchable text recognize tesseract extract copy pdf',
    requiresDocument: true,
    outputKind: 'pdf',
    icon: 'ocr'
  },
  {
    id: 'deskew-enhance',
    label: 'Page deskew & scan clean',
    category: 'extras',
    summary: 'Auto-straighten tilted scans and boost contrast for crisp white backgrounds.',
    fullDescription: 'Detect skewed phone scans automatically via projection-profile analysis, rotate pages back level, and clean gray shadows into bright, readable archival copies.',
    features: [
      'Auto-detect skew angle (-10° to +10°) or dial in a manual angle',
      'Presets: Clean Scan, Crisp B&W, Grayscale Boost, or Deskew Only',
      'Adjustable enhancement strength with live before/after page preview',
      'Shows detected tilt angle per page and exports a clean PDF'
    ],
    inputs: 'Scanned PDF',
    keywords: 'deskew straighten tilt scan enhance clean contrast shadow bw',
    requiresDocument: true,
    outputKind: 'pdf',
    icon: 'deskew'
  },
  {
    id: 'visual-compare',
    label: 'Visual PDF compare',
    category: 'inspector',
    summary: 'Import multiple PDFs, pick any two, and compare side by side, diff overlay, or extracted text.',
    fullDescription: 'Import multiple PDF files (plus your active workspace PDF if open), choose any two versions with the A/B pickers, swap instantly, and inspect every page side by side, with a coral pixel-difference overlay, or with copyable side-by-side text and vocabulary overlap.',
    features: [
      'Import multiple PDFs at once and pick any two to compare',
      'Side-by-side page view, coral pixel-diff overlay, and full-document Text diff mode',
      'Reports changed-pixel percentage per page and vocabulary overlap across documents',
      'One-click Swap and Copy buttons; works standalone or with your open workspace file'
    ],
    inputs: '2 or more PDF files',
    keywords: 'compare visual text diff side by side overlay revision highlight changes overlap copy multiple select',
    requiresDocument: false,
    outputKind: 'report',
    icon: 'visualCompare'
  },
  {
    id: 'batch-process',
    label: 'Batch processing',
    category: 'inspector',
    summary: 'Run one operation across multiple PDFs at once and download a single ZIP.',
    fullDescription: 'Queue several PDF files together and apply optimize, grayscale, sanitize, flatten, Bates numbering, page resize, booklet, QR stamp, deskew, reverse, encrypt, or OCR text extraction in one batch.',
    features: [
      'Select or drop multiple PDFs with live per-file status tracking',
      '12 ready-to-run batch actions including OCR text and AES-256 encrypt',
      'Automatically bundles all succeeded outputs into one ZIP file',
      'Gracefully reports per-file errors without stopping the batch'
    ],
    inputs: 'Multiple PDFs',
    keywords: 'batch multiple bulk zip automate process many files queue',
    requiresDocument: false,
    outputKind: 'zip',
    icon: 'batch'
  }
];

export const HOME_TOOL_GROUPS = [
  {
    id: 'popular',
    label: 'Popular tools',
    toolIds: ['organize-grid', 'merge-pages', 'edit-studio']
  },
  {
    id: 'organize',
    label: 'Organize & merge',
    toolIds: ['reverse-pages', 'n-up', 'booklet-layout', 'resize-pages', 'split-advanced', 'split-bookmarks-ranges', 'extract-images', 'remove-blanks']
  },
  {
    id: 'edit',
    label: 'Edit & mark up',
    toolIds: ['sign-pdf', 'stamp-watermark', 'image-qr-watermark', 'crop-pages', 'bates-number', 'overlay-pdf', 'grayscale-pdf', 'deskew-enhance']
  },
  {
    id: 'convert',
    label: 'Convert & optimize',
    toolIds: ['ocr-pdf', 'images-to-pdf', 'text-to-pdf', 'pdf-to-images', 'pdf-to-text', 'pdf-to-csv', 'pdf-to-docx', 'compress-pdf']
  },
  {
    id: 'security',
    label: 'Security & forms',
    toolIds: ['protect-pdf', 'unlock-pdf', 'redact-pdf', 'sanitize-pdf', 'flatten-pdf', 'fill-forms', 'unlock-forms', 'metadata-details']
  },
  {
    id: 'inspector',
    label: 'Inspector & workflows',
    toolIds: ['pdf-info', 'bookmarks-editor', 'visual-compare', 'batch-process', 'pipeline-builder']
  }
];

const FAVORITES_KEY = 'pdf-studio-favorites-v1';
const RECENTS_KEY = 'pdf-studio-recents-v1';

export function getCategoryLabel(categoryId) {
  return TOOL_CATEGORIES.find(c => c.id === categoryId)?.label || 'Tools';
}

export function getToolById(toolId) {
  return TOOL_CATALOG.find(tool => tool.id === toolId) || null;
}

export function countToolsByCategory() {
  const counts = { all: TOOL_CATALOG.length };
  for (const tool of TOOL_CATALOG) {
    counts[tool.category] = (counts[tool.category] || 0) + 1;
  }
  return counts;
}

export function filterTools(query = '', category = 'all') {
  const normalized = String(query || '').trim().toLowerCase();
  return TOOL_CATALOG.filter(tool => {
    if (category && category !== 'all' && tool.category !== category) return false;
    if (!normalized) return true;
    const haystack = `${tool.label} ${tool.summary} ${tool.fullDescription || ''} ${(tool.features || []).join(' ')} ${tool.keywords} ${tool.category}`.toLowerCase();
    return normalized.split(/\s+/).every(token => haystack.includes(token));
  });
}

export function loadFavoriteTools() {
  try {
    const raw = window.localStorage.getItem(FAVORITES_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter(id => Boolean(getToolById(id))) : [];
  } catch {
    return [];
  }
}

export function saveFavoriteTools(ids) {
  try {
    window.localStorage.setItem(FAVORITES_KEY, JSON.stringify([...new Set(ids)]));
  } catch {
    // Ignore storage quota issues
  }
}

export function loadRecentTools() {
  try {
    const raw = window.localStorage.getItem(RECENTS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter(id => Boolean(getToolById(id))) : [];
  } catch {
    return [];
  }
}

export function recordRecentTool(toolId, limit = 12) {
  if (!getToolById(toolId)) return loadRecentTools();
  const next = [toolId, ...loadRecentTools().filter(id => id !== toolId)].slice(0, limit);
  try {
    window.localStorage.setItem(RECENTS_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota issues
  }
  return next;
}
