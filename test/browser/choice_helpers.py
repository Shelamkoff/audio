"""User-level selection helper for the demo's custom theme combobox."""
def choose_theme(page, value):
    control = page.get_by_role('combobox', name='Theme', exact=True)
    control.click()
    page.get_by_role('option', name={'auto':'System','light':'Light','dark':'Dark'}[value], exact=True).click()
