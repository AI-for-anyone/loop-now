import { QueryClientProvider } from '@tanstack/react-query'
import { createBrowserRouter, RouterProvider } from 'react-router'
import { TooltipProvider } from '@/components/ui/tooltip'
import { createQueryClient } from './query-client'
import { routes } from './routes'

const queryClient = createQueryClient()

// The console is served at the root, except the demo build, which lives under /demo/ (vite.config.ts sets the base).
const basename = import.meta.env.BASE_URL.replace(/\/+$/, '')
const router = createBrowserRouter(routes, basename ? { basename } : undefined)

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <RouterProvider router={router} />
      </TooltipProvider>
    </QueryClientProvider>
  )
}
