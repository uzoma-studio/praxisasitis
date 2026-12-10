'use client'

import { FormEvent, useEffect, useRef, useState } from 'react'
import dynamic from 'next/dynamic'
import { AnimatePresence, motion } from 'motion/react'
import { HoverText } from '../components/HoverText'

// LocationPicker touches window/document via Leaflet at import time, so it
// can't be part of the server-rendered pass. AddPostForm is already a
// Client Component, so ssr:false is allowed to be called right here.
const LocationPicker = dynamic(() => import('./LocationPicker').then((m) => m.LocationPicker), {
  ssr: false,
  loading: () => <p className="text-xs opacity-60">Loading map…</p>,
})

type Tag = {
  id: string
  name: string
  color?: string | null
}

const scales = [
  { value: 'small', label: 'Small group (10 people or fewer)' },
  { value: 'neighbourhood', label: 'Neighbourhood' },
  { value: 'city-wide', label: 'City-wide' },
  { value: 'multi-city', label: 'Multi-city' },
]

// Vercel rejects request bodies over 4.5 MB and uploads currently go through
// /api/media, so keep each file under that. Raise this once uploads go
// directly to storage. Keep the image list in sync with Media.ts.
const MAX_FILE_MB = 4
const MAX_FILE_BYTES = MAX_FILE_MB * 1024 * 1024
const MAX_FILES = 10
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif']
const IMAGE_ACCEPT = IMAGE_TYPES.join(',')
const ACCEPT = [...IMAGE_TYPES, 'audio/*', 'video/*', 'application/pdf'].join(',')

function isAllowedType(file: File) {
  return (
    IMAGE_TYPES.includes(file.type) ||
    file.type.startsWith('audio/') ||
    file.type.startsWith('video/') ||
    file.type === 'application/pdf'
  )
}

function fileKind(file: File) {
  if (file.type.startsWith('image/')) return 'Image'
  if (file.type.startsWith('audio/')) return 'Audio'
  if (file.type.startsWith('video/')) return 'Video'
  return 'PDF'
}

function formatSize(bytes: number) {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

// Gives every upload a unique name so two files can never collide,
// even when they're uploaded at the same moment or retried.
function uniqueFile(file: File) {
  const dot = file.name.lastIndexOf('.')
  const base = dot > 0 ? file.name.slice(0, dot) : file.name
  const ext = dot > 0 ? file.name.slice(dot) : ''
  const safe =
    base
      .replace(/[^\w-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'upload'

  return new File([file], `${safe}-${crypto.randomUUID().slice(0, 8)}${ext}`, {
    type: file.type,
  })
}

async function uploadFile(file: File, attempt = 0): Promise<string> {
  const data = new FormData()

  data.append('file', uniqueFile(file))
  data.append('_payload', JSON.stringify({ alt: file.name.replace(/\.[^/.]+$/, '') }))

  let response: Response

  try {
    response = await fetch('/api/media', { method: 'POST', body: data })
  } catch {
    // Network-level failure ("Failed to fetch"): retry twice before giving up
    if (attempt < 2) return uploadFile(file, attempt + 1)

    throw new Error(
      `Network problem while uploading ${file.name}. Check your connection and try again.`,
    )
  }

  const result = await response.json().catch(() => null)

  if (!response.ok) {
    console.error('Media upload failed:', result)
    throw new Error(
      result?.errors?.[0]?.message || result?.message || `Could not upload ${file.name}`,
    )
  }

  return result.doc.id as string
}

// Sequential on purpose: avoids filename races and keeps weak mobile
// connections from juggling ten uploads at once.
async function uploadFiles(files: File[]) {
  const ids: string[] = []

  for (const file of files) {
    ids.push(await uploadFile(file))
  }

  return ids
}

export function AddPostForm({ tags }: { tags: Tag[] }) {
  const locationDescriptionRef = useRef<HTMLInputElement>(null)

  const [selectedTagIds, setSelectedTagIds] = useState<string[]>([])
  const [coverFile, setCoverFile] = useState<File | null>(null)
  const [coverPreview, setCoverPreview] = useState<string | null>(null)
  const [mediaFiles, setMediaFiles] = useState<File[]>([])
  const [isSubmitting, setIsSubmitting] = useState(false)

  // Field-adjacent validation errors, plus a top-of-form banner for
  // async/server-side outcomes (upload failures, submission errors,
  // success confirmation) that aren't tied to one specific field.
  const [tagsError, setTagsError] = useState<string | null>(null)
  const [locationError, setLocationError] = useState<string | null>(null)
  const [coverError, setCoverError] = useState<string | null>(null)
  const [mediaError, setMediaError] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [successMessage, setSuccessMessage] = useState<string | null>(null)

  const [lat, setLat] = useState<number | undefined>(undefined)
  const [lng, setLng] = useState<number | undefined>(undefined)

  // Preview for the cover image. The object URL is revoked whenever the
  // cover changes or the form unmounts.
  useEffect(() => {
    if (!coverFile) {
      setCoverPreview(null)
      return undefined
    }

    const url = URL.createObjectURL(coverFile)
    setCoverPreview(url)

    return () => URL.revokeObjectURL(url)
  }, [coverFile])

  function toggleTag(tagId: string) {
    setSelectedTagIds((current) =>
      current.includes(tagId) ? current.filter((id) => id !== tagId) : [...current, tagId],
    )
  }

  function pickCover(files: File[]) {
    const file = files[0]
    if (!file) return

    if (!IMAGE_TYPES.includes(file.type)) {
      setCoverError('The cover must be an image (JPG, PNG, WebP, GIF or AVIF).')
    } else if (file.size > MAX_FILE_BYTES) {
      setCoverError(`${file.name} is over ${MAX_FILE_MB} MB.`)
    } else {
      setCoverFile(file)
      setCoverError(null)
    }
  }

  function removeCover() {
    setCoverFile(null)
    setCoverError(null)
  }

  function addMediaFiles(incoming: File[]) {
    const problems: string[] = []
    const accepted: File[] = []

    for (const file of incoming) {
      if (!isAllowedType(file)) {
        problems.push(`${file.name} is not a supported file type.`)
      } else if (file.size > MAX_FILE_BYTES) {
        problems.push(`${file.name} is over ${MAX_FILE_MB} MB.`)
      } else {
        accepted.push(file)
      }
    }

    const room = MAX_FILES - mediaFiles.length

    if (accepted.length > room) {
      problems.push(`You can add up to ${MAX_FILES} files.`)
    }

    setMediaFiles((current) => [...current, ...accepted.slice(0, room)])
    setMediaError(problems.length ? problems.join(' ') : null)
  }

  function removeMediaFile(index: number) {
    setMediaFiles((current) => current.filter((_, i) => i !== index))
    setMediaError(null)
  }

  function useMyLocation() {
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        setLat(coords.latitude)
        setLng(coords.longitude)
        setLocationError(null)
      },
      () =>
        setLocationError(
          'We could not access your location. You can search or click the map instead.',
        ),
    )
  }

  // Plain map click — only updates coordinates, leaves the location
  // description field alone (matches the admin GeoPointField's behavior).
  function handleMapPick(pickedLat: number, pickedLng: number) {
    setLat(pickedLat)
    setLng(pickedLng)
    setLocationError(null)
  }

  // Search result selection — updates coordinates AND auto-fills the
  // location description, same as the admin's sibling-field behavior.
  function handleSelectSearchResult(result: { lat: number; lng: number; description: string }) {
    setLat(result.lat)
    setLng(result.lng)
    setLocationError(null)
    if (locationDescriptionRef.current) {
      locationDescriptionRef.current.value = result.description
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const formElement = event.currentTarget
    setFormError(null)
    setTagsError(null)
    setLocationError(null)
    setSuccessMessage(null)

    const form = new FormData(formElement)

    let hasError = false

    if (!selectedTagIds.length) {
      setTagsError('Please select at least one issue tag.')
      hasError = true
    }

    if (lat === undefined || lng === undefined) {
      setLocationError('Please search for a location or click the map to place a pin.')
      hasError = true
    }

    if (hasError) return

    setIsSubmitting(true)

    try {
      const coverIds = await uploadFiles(coverFile ? [coverFile] : [])
      const mediaIds = await uploadFiles(mediaFiles)

      const response = await fetch('/api/post-submissions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          authorName: form.get('authorName'),
          email: form.get('email'),
          title: form.get('title'),
          dateStart: form.get('dateStart'),
          dateEnd: form.get('dateEnd') || undefined,
          locationDescription: form.get('locationDescription'),
          latitude: lat,
          longitude: lng,
          scale: form.get('scale'),
          issueTags: selectedTagIds,
          whatDidWeDo: form.get('whatDidWeDo'),
          whatDidWeLearn: form.get('whatDidWeLearn'),
          whatIsStillUnclear: form.get('whatIsStillUnclear'),
          request: form.get('request') || undefined,
          locationSensitive: form.get('locationSensitive') === 'on',
          coverImage: coverIds[0],
          media: mediaIds,
        }),
      })

      if (!response.ok) {
        const error = await response.json()
        throw new Error(error.message ?? 'Your post could not be submitted.')
      }

      formElement.reset()
      setSelectedTagIds([])
      setCoverFile(null)
      setCoverError(null)
      setMediaFiles([])
      setMediaError(null)
      setLat(undefined)
      setLng(undefined)
      setSuccessMessage('Thank you. Your post has been sent for editorial review.')

      setTimeout(() => {
        setSuccessMessage(null)
      }, 5000)
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Something went wrong.')
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <main className="min-h-screen bg-paper px-6 py-26 text-ink lg:px-0">
      <AnimatePresence>
        {(formError || successMessage) && (
          <motion.div
            initial={{ opacity: 0, y: -20, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -20, scale: 0.98 }}
            transition={{ duration: 0.25, ease: 'easeOut' }}
            className="fixed left-1/2 top-6 z-[9999] w-[calc(100%-2rem)] max-w-xl -translate-x-1/2"
            role={formError ? 'alert' : 'status'}
          >
            <div
              className={`flex items-start justify-between gap-6 border bg-paper px-5 py-4 shadow-lg ${
                formError ? 'border-red-700' : 'border-ink'
              }`}
            >
              <div className="flex items-start gap-3">
                <span
                  className={`mt-1 flex h-5 w-5 shrink-0 items-center justify-center rounded-full font-mono text-xs font-bold ${
                    formError ? 'bg-red-700 text-white' : 'bg-praxisgreen text-white'
                  }`}
                >
                  {formError ? '!' : '✓'}
                </span>

                <p className="text-sm leading-relaxed">{formError ?? successMessage}</p>
              </div>

              <button
                type="button"
                onClick={() => {
                  setFormError(null)
                  setSuccessMessage(null)
                }}
                className="shrink-0 font-mono text-xs opacity-50 transition-opacity hover:opacity-100"
                aria-label="Dismiss notification"
              >
                ×
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
      <div className="mx-auto max-w-5xl ">
        <header className="mb-12 border-b border-ink pb-8">
          <p className="mb-4 font-mono text-xs font-bold uppercase tracking-widest">
            Community archive
          </p>
          <h1 className="font-mono text-4xl font-black uppercase sm:text-6xl">Add a post</h1>
          <p className="mt-5 max-w-2xl text-sm leading-relaxed">
            Share an action, campaign, or experience. Posts are reviewed before they appear in the
            archive.
          </p>
        </header>

        <form onSubmit={submit} className="grid gap-12 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="space-y-8">
            {(formError || successMessage) && (
              <p
                className={`border p-4 text-sm ${
                  formError ? 'border-red-700 text-red-700' : 'border-ink'
                }`}
                role="status"
              >
                {formError ?? successMessage}
              </p>
            )}

            <Field label="Your name or pseudonym">
              <input name="authorName" required placeholder="Your name" className={inputClass} />
            </Field>

            <Field label="Email (only visible to editors)">
              <input
                name="email"
                type="email"
                autoComplete="email"
                required
                placeholder="you@example.com"
                className={inputClass}
              />
            </Field>

            <div className="grid gap-8 sm:grid-cols-2">
              <Field label="Action date">
                <input name="dateStart" type="date" required className={inputClass} />
              </Field>

              <Field label="End date (if applicable)">
                <input name="dateEnd" type="date" className={inputClass} />
              </Field>
            </div>

            <Field label="Location">
              <input
                ref={locationDescriptionRef}
                name="locationDescription"
                required
                placeholder="e.g. Gwagwalada, Federal Capital Territory"
                className={inputClass}
              />
            </Field>

            <Field label="Search for a location or click the map">
              <div className="relative isolate">
                <LocationPicker
                  lat={lat}
                  lng={lng}
                  onPick={handleMapPick}
                  onSelectSearchResult={handleSelectSearchResult}
                />
              </div>
              {locationError && (
                <p className="mt-2 text-sm text-red-700" role="alert">
                  {locationError}
                </p>
              )}
            </Field>

            <button
              type="button"
              onClick={useMyLocation}
              className="border border-ink px-4 py-3 font-mono text-xs font-bold uppercase hover:bg-ink hover:text-paper"
            >
              ◎ Use my current location
            </button>

            <label className="flex cursor-pointer gap-3 text-sm">
              <input
                name="locationSensitive"
                type="checkbox"
                className="mt-1 h-4 w-4 accent-black"
              />
              <span>
                Hide my precise location publicly. Editors can use the location privately during
                review.
              </span>
            </label>

            <Field label="Scale of action">
              <select name="scale" required defaultValue="" className={inputClass}>
                <option value="" disabled>
                  Select scale
                </option>
                {scales.map((scale) => (
                  <option key={scale.value} value={scale.value}>
                    {scale.label}
                  </option>
                ))}
              </select>
            </Field>

            <fieldset>
              <legend className="mb-3 font-mono text-sm font-bold">Issue tags</legend>
              <div className="flex flex-wrap gap-2">
                {tags.map((tag) => {
                  const selected = selectedTagIds.includes(tag.id)

                  return (
                    <button
                      key={tag.id}
                      type="button"
                      onClick={() => toggleTag(tag.id)}
                      style={selected ? { backgroundColor: tag.color ?? '#008a42' } : undefined}
                      className={`flex items-center gap-2 rounded-full border border-ink px-4 py-2 text-sm ${
                        selected ? 'text-white' : ''
                      }`}
                    >
                      <span
                        className={`h-2.5 w-2.5 rounded-full ${selected ? 'bg-white' : ''}`}
                        style={!selected ? { backgroundColor: tag.color ?? '#008a42' } : undefined}
                      />
                      {tag.name}
                    </button>
                  )
                })}
              </div>
              {tagsError && (
                <p className="mt-2 text-sm text-red-700" role="alert">
                  {tagsError}
                </p>
              )}
            </fieldset>

            <Field label="Title">
              <input
                name="title"
                required
                placeholder="Give this case a clear title"
                className={inputClass}
              />
            </Field>

            <StoryField
              name="whatDidWeDo"
              label="What did we do?"
              hint="Tell the story of the action. Start a new line for each paragraph."
              required
            />

            <StoryField
              name="whatDidWeLearn"
              label="What did we learn?"
              hint="What should others know from this experience? Start a new line for each paragraph."
              required
            />

            <StoryField
              name="whatIsStillUnclear"
              label="What is still unclear?"
              hint="Name open questions, risks, or things you are still working out. Start a new line for each paragraph."
              required
            />

            <StoryField
              name="request"
              label="Request (optional)"
              hint="For example: We need a lawyer, documentation, funding, or solidarity."
            />

            <fieldset>
              <legend className="mb-1 font-mono text-sm font-bold">Media gallery (optional)</legend>
              <p className="mb-3 text-xs opacity-70">
                Extra images, audio, video or PDFs that help tell the story. Up to {MAX_FILES}{' '}
                files, {MAX_FILE_MB} MB each.
              </p>

              <label className="inline-block cursor-pointer border border-ink px-4 py-3 font-mono text-xs font-bold uppercase hover:bg-ink hover:text-paper">
                + Add media
                <input
                  type="file"
                  multiple
                  accept={ACCEPT}
                  className="sr-only"
                  onChange={(event) => {
                    addMediaFiles(Array.from(event.target.files ?? []))
                    // Reset so picking the same file again still fires onChange.
                    event.target.value = ''
                  }}
                />
              </label>

              {mediaError && (
                <p className="mt-3 text-sm text-red-700" role="alert">
                  {mediaError}
                </p>
              )}

              {mediaFiles.length > 0 && (
                <ul className="mt-4 space-y-2">
                  {mediaFiles.map((file, index) => (
                    <li
                      key={`${file.name}-${file.size}-${index}`}
                      className="flex items-center justify-between gap-3 border border-ink/30 px-3 py-2 text-xs"
                    >
                      <span className="min-w-0">
                        <span className="block truncate font-mono font-bold">{file.name}</span>
                        <span className="opacity-60">
                          {fileKind(file)} · {formatSize(file.size)}
                        </span>
                      </span>

                      <button
                        type="button"
                        onClick={() => removeMediaFile(index)}
                        className="shrink-0 font-mono opacity-50 transition-opacity hover:opacity-100"
                        aria-label={`Remove ${file.name}`}
                      >
                        ×
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </fieldset>

            <button
              type="submit"
              disabled={isSubmitting}
              className="w-full bg-ink px-6 py-5 font-mono text-sm font-bold uppercase text-paper transition-colors hover:bg-praxisgreen disabled:cursor-wait disabled:opacity-60"
            >
              {isSubmitting ? 'Submitting…' : 'Submit for review →'}
            </button>
          </div>

          {/* On mobile this grid is a single column, so items stack by DOM
              order — order-first moves the cover image block above the
              fields on small screens. lg:order-none reverts to normal
              source order once the two-column desktop grid kicks in, so
              desktop is unaffected. */}
          <aside className="order-first lg:order-none lg:pt-3">
            <div>
              <div className="relative">
                <label className="block cursor-pointer">
                  <input
                    type="file"
                    accept={IMAGE_ACCEPT}
                    className="sr-only"
                    onChange={(event) => {
                      pickCover(Array.from(event.target.files ?? []))
                      // Reset so picking the same file again still fires onChange.
                      event.target.value = ''
                    }}
                  />

                  <div className="flex aspect-square items-center justify-center overflow-hidden border border-dashed border-ink/60">
                    {coverPreview ? (
                      <img src={coverPreview} alt="" className="h-full w-full object-cover" />
                    ) : (
                      <span className="text-5xl font-light">+</span>
                    )}
                  </div>
                </label>

                {coverPreview && (
                  <button
                    type="button"
                    onClick={removeCover}
                    className="absolute right-3 top-3 z-10 flex h-9 w-9 items-center justify-center bg-ink text-paper transition-opacity hover:opacity-80"
                    aria-label="Remove cover image"
                  >
                    ×
                  </button>
                )}
              </div>

              <p className="mt-3 font-mono text-xs font-bold">Add cover image</p>
              <p className="mt-1 text-xs opacity-70">One image, up to {MAX_FILE_MB} MB.</p>

              {coverError && (
                <p className="mt-3 text-sm text-red-700" role="alert">
                  {coverError}
                </p>
              )}
            </div>
          </aside>
        </form>
      </div>

      <section className="border-t border-ink px-6 mt-16 pt-16 text-center">
        <HoverText
          as="p"
          text={'Tell No Lies, Claim\nNo Easy Victory'}
          className="font-mono lg:text-6xl text-2xl font-black uppercase tracking-wide"
        />
      </section>
    </main>
  )
}

const inputClass =
  'w-full border border-ink bg-transparent px-5 py-4 font-mono text-sm outline-none placeholder:text-ink/45 focus:ring-1 focus:ring-ink'

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-3 block font-mono text-sm font-bold">{label}</span>
      {children}
    </label>
  )
}

function StoryField({
  name,
  label,
  hint,
  required = false,
}: {
  name: string
  label: string
  hint: string
  required?: boolean
}) {
  return (
    <label className="block">
      <span className="font-mono text-sm font-bold">{label}</span>
      <span className="mb-3 mt-1 block text-xs opacity-70">{hint}</span>
      <textarea
        name={name}
        required={required}
        rows={10}
        className={`${inputClass} resize-y leading-relaxed`}
      />
    </label>
  )
}
