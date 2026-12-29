export const DRAWING_EXTENSION = /\.excalidraw$/i

export const isDrawingFile = (name: string) => DRAWING_EXTENSION.test(name)
