// captureIfFront keeps a capture of a window only when the expected tab was in front of it the whole time: in front
// right before and right after the capture, and no other tab of the window came to the front in between (switched).
// Otherwise the picture could be another tab's page, so it throws notFront.

export const notFront =
  'Another tab came to the front of that window while the screenshot was taken, so it was not kept (it could have shown a page that is not yours). Take it again.'

export async function captureIfFront<T>(isFront: () => Promise<boolean>, switched: () => boolean, capture: () => Promise<T>): Promise<T> {
  if (switched() || !(await isFront())) throw new Error(notFront)
  const shot = await capture()
  if (switched() || !(await isFront())) throw new Error(notFront)
  return shot
}
