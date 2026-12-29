import { useState, type ComponentProps } from 'react'

type Transfer = Pick<ComponentProps<'div'>, 'onPaste' | 'onDragOver' | 'onDragLeave' | 'onDrop'>

// Scope file handling to the visible expense editor. A normal clipboard paste
// into an amount or note and a drag of selected text both belong to the field.
export function useReceiptTransfer(enabled: boolean, scan: (files: FileList) => void) {
  const [dragging, highlight] = useState(false)
  const transfer: Transfer | undefined = enabled
    ? {
        onPaste(event) {
          if (!event.currentTarget.contains(event.target as Node)) return
          const files = event.clipboardData.files
          if (!files[0]?.type.startsWith('image/')) return
          if (
            (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) &&
            event.clipboardData.getData('text/plain')
          )
            return
          event.preventDefault()
          scan(files)
        },
        onDragOver(event) {
          if (
            !event.dataTransfer.types.includes('Files') ||
            !event.currentTarget.contains(event.target as Node)
          )
            return
          event.preventDefault()
          event.dataTransfer.dropEffect = 'copy'
          highlight(true)
        },
        onDragLeave(event) {
          if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))
            return
          highlight(false)
        },
        onDrop(event) {
          highlight(false)
          if (!event.dataTransfer.files.length || !event.currentTarget.contains(event.target as Node))
            return
          event.preventDefault()
          scan(event.dataTransfer.files)
        },
      }
    : undefined
  return { transfer, dragging: enabled && dragging }
}
