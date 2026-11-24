# PDF Studio Development Prompt History

The following prompts record the requirements and iterative changes used to develop PDF Studio.

## Initial build and organization tools

1. “Hey, I want to build a web tool named PDF STUDIO, a full PDF app on your own laptop, with no uploads, no account, and no internet needed.”
2. “I will tell you the requirements one after another. First create the web app consisting of Organize: Merge, split, reorder, rotate, delete, duplicate, extract pages, insert blank page, and crop.”
3. “Please use `/ponytail.md` and `/SKILL.md` conventions while working.”

## Editing tools

4. “Edit: Add text, add image, highlight, draw, shapes, whiteout, redact, sign, fill forms. Add this functionality.”
5. “I cannot see the options for Add text, add image, highlight, draw, shapes, whiteout, and redact.”
6. “Use the `/unslop` and `/ponytail` skills from their respective markdowns.”

## Testing and editor interaction

7. “I have a PDF in this directory. I want you to use that PDF for testing.”
8. “The Stamp or annotation is still undraggable.”
9. “Test the current implementation.”
10. “Now it is movable. Make sure the selection box follows the object's orientation and allow changing its size and angle using the box nodes.”
11. “Test the resize and rotation changes.”
12. “Rotation is not working.”
13. “Everything works well. Remove the Download PDF button and add a Save button. Make the stamp able to change its angle.”

## Save and apply-all behavior

14. “After making a single change, make the Save button active and use a proper color for that button.”
15. “When clicking Save, ask to save and apply changes to all pages. Show two options: Save and Apply changes to all pages and save.”
16. “On Save, save the changes normally. On Apply changes to all pages and save, save relevant changes, such as stamps, to every page.”
17. “Remove the Detect scanned text button because scanned text detection should work automatically.”
18. “Make text-selection behavior available in the PDF editor, similar to selecting text in the PDF viewer.”

## Convert and finish tools

19. “Add Convert: Images to PDF, PDF to images, and PDF to text.”
20. “Add Finish: Compress, edit details, remove details, and compare two PDFs.”
21. “Allow uploading images as well.”
22. “Change ‘Private by design’ to ‘Keep your data private’.”
23. “Remove Images to PDF from the header because images can already be uploaded directly.”
24. “Add Select all and Download buttons.”
25. “For Compress, show the original file size, recommended compressed size, and a manual input for the target compressed size.”

## Acceptance testing

26. “Test the completed application with Wi-Fi off: edit a 50-page PDF using tools from all five feature groups.”
27. “Confirm that the saved file opens correctly in another PDF reader.”
28. “Confirm that redacted text cannot be selected or found by search afterwards.”
29. “Confirm that compression shows the file size before and after.”
30. “Test these acceptance parameters.”
31. “Use the available six-page test PDF for browser testing and report the results.”

## Repository and publishing

32. “Everything works well; remove the Add PDFs button.”
33. “Remove the Add PDFs button from the header.”
34. “Push the project to https://github.com/saurabh9t9/PDF-Studio.”
35. “I do not want the PDF, `unslop.md`, or `ponytail.md` files to be uploaded.”
36. “Remove those files from Git history.”
37. “Add README, Structure, and Design Markdown files and push only these documentation files.”
38. “What stack is used by this project?”
39. “Is it a MERN stack?”
40. “Add a requirements file, and add a prompt file containing all the prompts used for this project.”
