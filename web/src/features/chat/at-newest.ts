// The end of the conversation is on screen (or a few lines from it).
export const isAtNewest = (el: Pick<HTMLElement, 'scrollHeight' | 'scrollTop' | 'clientHeight'>) => el.scrollHeight - el.scrollTop - el.clientHeight < 80
