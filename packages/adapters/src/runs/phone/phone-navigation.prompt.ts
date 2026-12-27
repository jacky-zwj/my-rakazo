export function phoneNavigationGoal(app: string | undefined) {
  return app === undefined
    ? "Return to the test phone home screen. Use Home."
    : `Open this app on the test phone: ${JSON.stringify(app)}. Use Launch with that exact app name.`;
}

/** Asks for an app's text field to take typing. Which text goes in is not the model's to choose. */
export function phoneFieldGoal(app: string) {
  return `Tap the search box or text field of this app on the test phone so that it takes typing: ${JSON.stringify(app)}. When a text field already has the cursor, use Type with any short text. When the app is not on screen, use Launch with that exact app name.`;
}
