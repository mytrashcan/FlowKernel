# Accessibility at FlowKernel

Our goal is for people to register a repository, start a build, follow its progress and retrieve an artifact using a keyboard, assistive technology or a small screen.

## Current coverage

The console and documentation use English. Local checks in Microsoft Edge on Windows covered all six console tabs at viewport widths of 390, 900 and 1230 pixels, including repository registration and the build history. This is a limited check. We have not completed a full screen reader, browser compatibility or WCAG conformance audit.

The build log can receive keyboard focus. Step details list dependencies and text statuses. Some views also use graphs, dense tables and frequently refreshed output. Long lines can require horizontal scrolling. If a diagram is difficult to read, the workflow YAML and step list provide the dependency information.

## Report a barrier

[Open an accessibility issue](https://github.com/mytrashcan/FlowKernel/issues/new?template=accessibility.md). Include the page, task, expected behavior and where you got stuck. Browser, zoom level, input method and assistive technology are helpful when relevant. Screenshots are optional. Please omit personal details and private build output.

## Review a console change

- Complete the changed task using only the keyboard. Check visible focus and the ability to leave each control.
- Check labels and error messages with assistive technology when available.
- Check narrow windows and 200% zoom for clipped controls.
- Convey state through text as well as color. Avoid moving focus when live logs update.
